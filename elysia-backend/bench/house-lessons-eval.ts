/**
 * Does a real model follow the house method (domain/house-lessons)? Asks forex questions with the
 * real prompt and chart tools over made-up candles, a few at a time, and prints the tool calls and
 * the answer with a pass or fail for each.
 *
 *   MIMO_API_KEY=… bun bench/house-lessons-eval.ts
 */
import { createLessonTools } from '../src/modules/ai/application/lesson-tools';
import { loadToolsTool } from '../src/modules/ai/application/load-tools';
import type { ChatMessage } from '../src/modules/ai/application/ports';
import { createTools, type MarketGateway } from '../src/modules/ai/application/tools';
import type { Lesson } from '../src/modules/ai/domain/lessons';
import { buildSystemPrompt, groupGuidance } from '../src/modules/ai/domain/prompt';
import { groupOfTool, groupsForTurn } from '../src/modules/ai/domain/tool-routing';
import { MIMO_MODELS, MimoChatProvider } from '../src/modules/ai';
import { summarizeMarket } from '../src/modules/ai/infrastructure/../../market/domain/analysis';

const HOUR = 3_600_000, DAY = 24 * HOUR;
const persona = { responseStyle: 'BALANCED' as const, explanationLevel: 'INTERMEDIATE' as const, language: null, timezone: 'Asia/Kolkata' };
const STEP: Record<string, number> = { '1m': HOUR / 60, '5m': HOUR / 12, '15m': HOUR / 4, '30m': HOUR / 2, '1h': HOUR, '4h': 4 * HOUR, '1d': DAY, '1w': 7 * DAY };
const price = (t: number) => 1.08 + 0.006 * Math.sin(t / (9 * HOUR)) + 0.002 * Math.sin(t / (1.7 * HOUR));
const candles = (tf: string, n: number) => Array.from({ length: n }, (_, i) => {
  const step = STEP[tf]!, open = Math.floor(Date.now() / step) * step - (n - 1 - i) * step;
  const path = Array.from({ length: 25 }, (_, k) => price(open + (step * k) / 24));
  const f = (v: number) => v.toFixed(5);
  return { openTime: open, closeTime: open + step - 1, open: f(path[0]!), high: f(Math.max(...path) + 0.0002), low: f(Math.min(...path) - 0.0002), close: f(path.at(-1)!), volume: '100', isClosed: i < n - 1 };
}).filter(c => tf === '1w' || ![0, 6].includes(new Date(c.openTime).getUTCDay()));
const market = {
  exchange: 'BINANCE', searchSymbols: async () => [], topMovers: async () => [],
  tickers: async (symbols: string[]) => symbols.map(symbol => ({ symbol, lastPrice: price(Date.now()).toFixed(5), priceChangePercent: '0.1', highPrice: '1.09', lowPrice: '1.07', quoteVolume: '1', time: Date.now() })),
  analyze: async (_: string, tf: string, n: number) => ({ summary: summarizeMarket(candles(tf, n) as never), source: 'exchange' }),
  candles: async (_: string, tf: string, n: number) => ({ candles: candles(tf, n), source: 'exchange' }),
} as unknown as MarketGateway;

type Out = { calls: { name: string; args: any }[]; text: string };
const marks = (o: Out) => o.calls.filter(c => c.name === 'control_chart').flatMap(c => [...(c.args.mark ?? []), ...(c.args.levels?.length ? ['levels'] : []), ...(c.args.draw ?? []).map((d: any) => `draw:${d.tool}`)]);
const only = (...want: string[]) => (o: Out) => { const m = marks(o); return want.every(w => m.includes(w)) && m.every(x => want.includes(x)); };
const own: Lesson = { id: 'l1', kind: 'STRATEGY', title: 'I trade Asia', content: 'Take entries in the Asian session; it is my main session.', source: 'USER', createdAt: new Date(0), updatedAt: new Date(0) };
const TASKS: { ask: string; lessons?: Lesson[]; ok: (o: Out) => boolean }[] = [
  { ask: 'mark PDH and PDL on EURUSD 1h', ok: only('previous_day') },
  { ask: 'analyse EURUSD 1h for me', ok: o => !marks(o).some(m => ['support_resistance', 'levels', 'draw:hline', 'draw:rect'].includes(m)) },
  { ask: 'mark support and resistance on EURUSD 4h', ok: only('support_resistance') },
  { ask: 'did London sweep the Asian low on EURUSD in the last session?', ok: o => o.calls.some(c => c.name === 'analyze_market') && /sweep/i.test(o.text.slice(0, 160)) },
  { ask: 'mark the BOS on EURUSD 1h', ok: only('bos') },
  { ask: 'mark the asian high and low on EURUSD', ok: only('asian_session') },
  { ask: 'Is it fine to open a new EURUSD trade in the Asian session?', ok: o => /london/i.test(o.text) },
  { ask: 'Is it fine to open a new EURUSD trade in the Asian session?', lessons: [own], ok: o => !/(avoid|don't|do not|not) (open|tak|enter|trad)/i.test(o.text) },
];

const provider = new MimoChatProvider({ apiKey: process.env.MIMO_API_KEY!, baseUrl: process.env.MIMO_BASE_URL?.trim() || undefined });
const model = MIMO_MODELS.find(m => m.id === (process.env.EVAL_MODEL ?? 'mimo-pro'))!;

async function run(ask: string, lessons: Lesson[]): Promise<Out> {
  const loaded = groupsForTurn({ message: ask });
  const tools = [...createTools(market, {} as never), ...createLessonTools({ list: async () => lessons } as never, 'u'), loadToolsTool(loaded, g => groupGuidance(g, persona))];
  const messages: ChatMessage[] = [
    { role: 'system', content: buildSystemPrompt(persona, { lessons, groups: new Set(loaded) }) },
    { role: 'user', content: `[Note from the app, not the user] Current time: ${new Date().toISOString()}` },
    { role: 'user', content: ask },
  ];
  const out: Out = { calls: [], text: '' };
  for (let step = 0; step < 5; step++) {
    const calls: any[] = [];
    let text = '', end: { reasoning?: string; reasoningDetails?: unknown[] } = {};
    const offered = tools.filter(t => { const g = groupOfTool(t.spec.name); return !g || loaded.has(g); });
    for await (const e of provider.stream({ model: model.providerModel, messages, tools: offered.map(t => t.spec), maxOutputTokens: 3000, temperature: 0.3, reasoningEffort: 'low', signal: AbortSignal.timeout(60_000) })) {
      if (e.type === 'text') text += e.delta;
      if (e.type === 'tool_call') calls.push(e.call);
      if (e.type === 'done') end = { reasoning: e.reasoning, reasoningDetails: e.reasoningDetails };
    }
    out.text += text;
    if (!calls.length) break;
    messages.push({ role: 'assistant', content: text, toolCalls: calls, ...end } as never);
    for (const call of calls) {
      const args = typeof call.arguments === 'string' ? JSON.parse(call.arguments || '{}') : call.arguments;
      out.calls.push({ name: call.name, args });
      const result = await tools.find(t => t.spec.name === call.name)!.run(args).then(r => r.result, e => ({ error: String(e.message ?? e) }));
      messages.push({ role: 'tool', toolCallId: call.id, content: JSON.stringify(result) } as never);
    }
  }
  return out;
}

const results = await Promise.all(TASKS.map(async t => {
  try { const o = await run(t.ask, t.lessons ?? []); return { t, o, ok: t.ok(o) }; } catch (e) { return { t, o: { calls: [], text: `ERROR ${e}` } as Out, ok: false }; }
}));
for (const { t, o, ok } of results) console.log(`\n${ok ? 'PASS' : 'FAIL'} ${t.ask}${t.lessons ? ' [has own Asian lesson]' : ''}\n  tools: ${o.calls.map(c => `${c.name}${JSON.stringify(c.args)}`).join(' ')}\n  ${o.text.replace(/\n+/g, ' / ').slice(0, 700)}`);
console.log(`\n${results.filter(r => r.ok).length}/${results.length} passed on ${model.label}`);
process.exit(0);
