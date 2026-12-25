import { expect, test } from 'bun:test';
import { MimoChatProvider, MimoResearchModel, MimoScriptLlm, MIMO_MODELS, type ChatStreamEvent } from '../../src/modules/ai';

const sse = (...chunks: unknown[]) =>
  new Response(chunks.map(c => `data: ${typeof c === 'string' ? c : JSON.stringify(c)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } });
// The shape MiMo streams: every delta carries content, reasoning_content and tool_calls, often null.
const delta = (d: Record<string, unknown>, finish: string | null = null) =>
  ({ model: 'mimo-v2.6-pro-ultraspeed', choices: [{ index: 0, delta: { role: 'assistant', content: null, reasoning_content: null, tool_calls: null, ...d }, finish_reason: finish }] });

async function collect(provider: MimoChatProvider, tools = false, sessionId?: string) {
  const events: ChatStreamEvent[] = [];
  for await (const e of provider.stream({
    sessionId,
    model: 'mimo-v2.6-pro-ultraspeed',
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'BTC?' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'get_tickers', arguments: '{"symbols":["BTCUSDT"]}' }], reasoning: 'think' },
      { role: 'tool', toolCallId: 'c1', content: '{"price":1}' },
    ],
    ...(tools && { tools: [{ name: 'show_chart', description: 'chart', parameters: { type: 'object' } }] }),
    maxOutputTokens: 100,
    temperature: 0.3,
  })) events.push(e);
  return events;
}

test('streams text as it arrives, assembles tool calls and reports usage', async () => {
  let request: any, url = '', auth = '';
  const provider = new MimoChatProvider({
    apiKey: 'tp-test',
    fetch: async (u, init) => {
      url = u; auth = new Headers(init?.headers).get('authorization') ?? '';
      request = JSON.parse(String(init?.body));
      return sse(
        delta({ reasoning_content: 'Look ' }),
        delta({ content: 'BTC ' }),
        delta({ content: 'is up.' }),
        delta({ tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'show_chart', arguments: '{"symbol": ' } }] }),
        delta({ tool_calls: [{ index: 0, function: { arguments: '"BTCUSDT"}' } }] }, 'tool_calls'),
        { choices: [], usage: { prompt_tokens: 20, completion_tokens: 7 } },
        '[DONE]',
      );
    },
  });
  const events = await collect(provider, true);
  expect(url).toBe('https://token-plan-sgp.xiaomimimo.com/v1/chat/completions');
  expect(auth).toBe('Bearer tp-test');
  expect(request).toMatchObject({ model: 'mimo-v2.6-pro-ultraspeed', stream: true, max_tokens: 100, tool_choice: 'auto', tools: [{ type: 'function', function: { name: 'show_chart' } }] });
  // Reasoning is not sent back; tool calls and results are.
  expect(request.messages[2]).toEqual({ role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_tickers', arguments: '{"symbols":["BTCUSDT"]}' } }] });
  expect(request.messages[3]).toEqual({ role: 'tool', tool_call_id: 'c1', content: '{"price":1}' });
  expect(events).toEqual([
    { type: 'text', delta: 'BTC ' },
    { type: 'text', delta: 'is up.' },
    { type: 'tool_call', call: { id: 'call_a', name: 'show_chart', arguments: '{"symbol": "BTCUSDT"}' } },
    { type: 'done', finishReason: 'tool_calls', usage: { inputTokens: 20, outputTokens: 7 }, reasoning: 'Look ' },
  ]);
});

test('MiMo uses OpenCode CLI headers and keeps affinity scoped to a session', async () => {
  const requests: Headers[] = [];
  const fetch = async (_url: string, init?: RequestInit) => {
    requests.push(new Headers(init?.headers));
    return sse('[DONE]');
  };
  const provider = new MimoChatProvider({ apiKey: 'tp-test', fetch });
  for (const sessionId of ['first', 'first', 'second']) await collect(provider, false, sessionId);
  const [first, repeated, second] = requests;
  const session = first!.get('x-opencode-session');
  expect(session).toMatch(/^ses_[0-9a-f]{64}$/);
  expect(first!.get('user-agent')).toBe('opencode/latest/2.5.1/cli');
  expect(first!.get('x-opencode-client')).toBe('cli');
  expect(first!.get('x-opencode-project')).toBe('trading-app');
  for (const name of ['x-session-id', 'x-opencode-session-id', 'x-session-affinity']) {
    expect(first!.get(name)).toBe(session);
  }
  expect(repeated!.get('x-opencode-session')).toBe(session);
  expect(second!.get('x-opencode-session')).not.toBe(session);

  await collect(new MimoChatProvider({ apiKey: 'custom', baseUrl: 'https://example.com/v1', fetch }));
  expect(Object.fromEntries(requests[3]!)).toEqual({ authorization: 'Bearer custom', 'content-type': 'application/json' });
});

test('maps key, rate-limit and quota failures without leaking the key', async () => {
  const failing = (status: number) => new MimoChatProvider({ apiKey: 'tp-secret', fetch: async () => Response.json({ error: { message: 'nope', code: String(status) } }, { status }) });
  const codes = await Promise.all([401, 429, 402, 500].map(async s => collect(failing(s)).catch(e => e)));
  expect(codes.map(e => [e.code, e.retryable])).toEqual([['AI_AUTH_ERROR', false], ['AI_RATE_LIMITED', true], ['AI_PROVIDER_QUOTA', false], ['AI_PROVIDER_ERROR', true]]);
  for (const e of codes) expect(e.message).not.toContain('tp-secret');
});

test('research and Morning Decode use the same endpoint without streaming', async () => {
  const bodies: any[] = [];
  const fetch = async (_u: string, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({ choices: [{ message: { content: ' Answer ', reasoning_content: 'r', tool_calls: bodies.length === 1 ? [{ id: 'x', function: { name: 'search_web', arguments: '{"query":"btc etf"}' } }] : null } }] });
  };
  const research = new MimoResearchModel({ apiKey: 'k', model: 'mimo-v2.6-pro-ultraspeed', fetch });
  expect(await research.complete({ messages: [{ role: 'user', content: 'q' }], tools: [{ name: 'search_web', description: 'd', parameters: { type: 'object' } }], maxOutputTokens: 500 }))
    .toEqual({ content: 'Answer', toolCalls: [{ id: 'x', name: 'search_web', arguments: '{"query":"btc etf"}' }], reasoning: 'r', model: 'mimo-v2.6-pro-ultraspeed' });
  const script = new MimoScriptLlm({ apiKey: 'k', model: 'mimo-v2.6-pro-ultraspeed', fetch });
  expect(await script.complete({ system: 's', user: 'u' })).toEqual({ text: 'Answer', model: 'mimo-v2.6-pro-ultraspeed' });
  expect(bodies[0]).not.toHaveProperty('stream');
  expect(bodies[1]).toMatchObject({ max_tokens: 6000, messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }] });
});

test('every MiMo profile supports tools and is served by the mimo provider', () => {
  expect(MIMO_MODELS.map(m => [m.id, m.provider, m.supportsTools])).toEqual([
    ['mimo-pro', 'mimo', true], ['mimo-flash', 'mimo', true], ['mimo-ultraspeed', 'mimo', true],
  ]);
  expect(MIMO_MODELS.every(m => m.thinkingOff && !m.reasoningEffort)).toBe(true);
});

test('reasoning effort is sent; a no-thinking retry switches thinking off instead', async () => {
  const bodies: any[] = [];
  const provider = new MimoChatProvider({ apiKey: 'k', fetch: async (_u, init) => { bodies.push(JSON.parse(String(init?.body))); return sse(delta({ content: 'ok' }, 'stop'), '[DONE]'); } });
  for (const disableThinking of [false, true]) {
    for await (const _ of provider.stream({ model: 'mimo-v2.6-pro', messages: [{ role: 'user', content: 'hi' }], maxOutputTokens: 10, reasoningEffort: 'low', disableThinking })) { /* drain */ }
  }
  expect(bodies[0]).toMatchObject({ reasoning_effort: 'low' });
  expect(bodies[0]).not.toHaveProperty('thinking');
  expect(bodies[1]).toMatchObject({ thinking: { type: 'disabled' } });
  expect(bodies[1]).not.toHaveProperty('reasoning_effort');
});

test('a reply that never starts is given up as retryable; one that has started is not cut', async () => {
  const silent = new MimoChatProvider({
    apiKey: 'k', stallMs: 20,
    fetch: (_u, init) => new Promise<Response>((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('aborted')))),
  });
  const read = async (provider: MimoChatProvider) => {
    const events: ChatStreamEvent[] = [];
    for await (const event of provider.stream({ model: 'm', messages: [{ role: 'user', content: 'hi' }], maxOutputTokens: 10 })) events.push(event);
    return events;
  };
  await expect(read(silent)).rejects.toMatchObject({ code: 'AI_TIMEOUT', retryable: true });

  const slow = new MimoChatProvider({
    apiKey: 'k', stallMs: 30,
    fetch: async () => new Response(new ReadableStream({
      async start(controller) {
        const send = (line: string) => controller.enqueue(new TextEncoder().encode(line));
        send('data: {"choices":[{"delta":{"reasoning_content":"thinking"}}]}\n');
        await Bun.sleep(80);
        send('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\ndata: [DONE]\n');
        controller.close();
      },
    })),
  });
  expect((await read(slow)).map(e => e.type)).toEqual(['text', 'done']);
});

test('a model the plan does not include is unavailable, so another can answer; other 400s are final', async () => {
  const failing = (message: string) => new MimoChatProvider({ apiKey: 'k', fetch: async () => Response.json({ error: { code: '400', message } }, { status: 400 }) });
  await expect(collect(failing('Unsupported model mimo-v2.6-pro-ultraspeed'))).rejects.toMatchObject({ code: 'AI_MODEL_UNAVAILABLE', retryable: true });
  await expect(collect(failing('max_tokens is too large'))).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR', retryable: false });
});

test('research and the briefing script run without hidden thinking, but only MiMo gets the field for it', async () => {
  const bodies: any[] = [];
  const fetch = async (_u: string, init?: RequestInit) => { bodies.push(JSON.parse(String(init?.body))); return Response.json({ choices: [{ message: { content: 'ok' } }] }); };
  for (const baseUrl of [undefined, 'https://api.openai.com/v1']) {
    await new MimoResearchModel({ apiKey: 'k', model: 'm', fetch, baseUrl }).complete({ messages: [{ role: 'user', content: 'q' }], maxOutputTokens: 10 });
    await new MimoScriptLlm({ apiKey: 'k', model: 'm', fetch, baseUrl }).complete({ system: 's', user: 'u' });
  }
  expect(bodies.map(b => b.thinking)).toEqual([{ type: 'disabled' }, { type: 'disabled' }, undefined, undefined]);
});
