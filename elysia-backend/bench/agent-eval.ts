/**
 * Agent eval: runs real user tasks through the real assistant (real tools, in-memory Postgres,
 * fake Binance data) against live chat models, and checks whether each model used the right tools.
 *
 *   MIMO_API_KEY=… bun bench/agent-eval.ts                           # MiMo Pro (default)
 *   CEREBRAS_API_KEY=… EVAL_MODELS=cerebras-qwen bun bench/agent-eval.ts
 *   OPENROUTER_API_KEY=… EVAL_MODELS=nemotron-free bun bench/agent-eval.ts
 *   CF_ACCOUNT_ID=… CF_API_TOKEN=… EVAL_MODELS=gpt-oss-120b bun bench/agent-eval.ts
 *   EVAL_MODELS=nemotron-free,gpt-oss-120b EVAL_TASKS=guide-holdings,rsi-backtest bun bench/agent-eval.ts
 *
 * Every task is a fresh conversation. Free endpoints share their rate limit with production:
 * one full run is roughly 12 tasks × 2-4 model calls per model. Results go to stdout as a table,
 * and as JSON to bench/results/agent-eval-<time>.json.
 */
import { mkdir } from 'node:fs/promises';
import { CEREBRAS_MODELS, CerebrasChatProvider, MIMO_MODELS, MimoChatProvider, NEMOTRON_FREE_MODEL, OpenRouterChatProvider, WORKERS_AI_MODELS, WorkersAiProvider, type ChatModelProvider, type ModelProfile } from '../src/modules/ai';
import { createTestApp } from '../tests/helpers/test-app';
import { activeUser } from '../tests/helpers/users';
import { candle } from '../tests/helpers/fake-market';
import { definition, recentWalk, seedCandles } from '../tests/backtesting/fixtures';

type Reply = { content: string; toolCalls: { name: string; ok: boolean; arguments: unknown; error?: string }[]; blockTypes: string[] };
type Task = {
  id: string;
  prompt: string;
  context?: Record<string, unknown>;
  /** Each inner list is "any of these tools"; every list must be satisfied. */
  needs: string[][];
  /** Tools that should not run for this request. */
  avoid?: string[];
  /** Extra check on the reply; return a failure reason or null. */
  check?: (reply: Reply) => string | null;
};

const mentions = (...words: string[]) => (r: Reply) =>
  words.some(w => r.content.toLowerCase().includes(w.toLowerCase())) ? null : `reply never mentions ${words.map(w => `"${w}"`).join(' or ')}`;

/** A call to one of `tools` ("a|b") whose arguments match. */
const calledWith = (tools: string, args: RegExp) => (r: Reply) =>
  r.toolCalls.some(c => c.ok && tools.split('|').includes(c.name) && args.test(JSON.stringify(c.arguments))) ? null : `no ${tools} call with ${args}`;

export const TASKS: Task[] = [
  { id: 'guide-holdings', prompt: 'How do I add the coins I own so you can review them?', needs: [['get_app_guide']], check: mentions('Edit holdings', 'Paste from Excel', 'Add row') },
  { id: 'guide-watchlist', prompt: 'Can I set a price alert or add BTC to a watchlist?', needs: [['get_app_guide']], check: mentions('Price alerts', 'Watchlist') },
  { id: 'guide-results', prompt: 'Where do I find my old backtest results?', needs: [['get_app_guide', 'suggest_next_steps', 'list_backtests']], check: mentions('Run history', 'Backtesting') },
  { id: 'price-check', prompt: 'Check Bitcoin right now', needs: [['get_tickers', 'analyze_market']], avoid: ['draft_strategy', 'start_live_test'] },
  { id: 'movers', prompt: "What are today's biggest gainers?", needs: [['get_top_movers']] },
  { id: 'chart', prompt: 'Show me BTC on the 1h chart with its 20 and 50 moving averages', needs: [['show_chart', 'control_chart']] },
  { id: 'context-pair', prompt: 'Is this a good time to enter?', context: { mode: 'analysis', symbol: 'SOLUSDT', exchange: 'BINANCE' }, needs: [['analyze_market', 'show_chart', 'get_tickers']],
    check: r => r.toolCalls.some(c => JSON.stringify(c.arguments).includes('SOLUSDT')) ? null : 'did not use the pair from the screen context' },
  { id: 'rsi-backtest', prompt: 'Make me a simple RSI dip-buying strategy for BTC on the 1h chart and backtest it', needs: [['draft_strategy'], ['run_backtest']], avoid: ['start_live_test'] },
  { id: 'my-strategy', prompt: 'Backtest my saved strategy over the last month', needs: [['list_strategies', 'run_backtest']], avoid: ['draft_strategy'] },
  { id: 'portfolio', prompt: 'Review my portfolio', context: { mode: 'portfolio' }, needs: [['get_my_holdings']] },
  { id: 'remember', prompt: "I'm a beginner and I never want to risk more than 1% of my account on a trade. Keep that in mind.", needs: [['remember']] },
  // The rules of the everyday tools: erasing, tracking, previous-day levels, learning, asking first.
  { id: 'erase', prompt: 'Remove the lines you drew on my BTC chart', needs: [['control_chart']], check: calledWith('control_chart', /"clearDrawings":"ai"|"removeMarks"/) },
  { id: 'open-chart', prompt: 'Take me to the ETH chart on 4h', needs: [['control_chart', 'open_page']], check: calledWith('control_chart|open_page', /"openChart":true|"page":"chart"/) },
  { id: 'previous-day', prompt: 'Mark the previous day high and low on BTC', needs: [],
    // The fake exchange has no daily candle, so the call itself is what counts, not its result.
    check: r => r.toolCalls.some(c => c.name === 'control_chart' && /previous_day/.test(JSON.stringify(c.arguments))) ? null : 'did not mark previous_day' },
  { id: 'plan', prompt: 'Draw a long trade plan on BTC 1h', needs: [['control_chart']], check: calledWith('control_chart', /"side":"long"/) },
  { id: 'tracking', prompt: 'Active tracking: BTCUSDT on 1h. Mark the range to watch.', needs: [['track_range']], avoid: ['suggest_next_steps'] },
  { id: 'learn', prompt: 'My setup is the London breakout retest: mark the Asian range, wait for a 15m close outside it, enter on the retest, stop beyond the wick, target 2R.', needs: [['learn']], check: calledWith('learn', /"kind":"STRATEGY"/) },
  { id: 'correct', prompt: 'No, that is wrong. Support must always come from daily closes, never from wicks.', needs: [['learn']], check: calledWith('learn', /"kind":"CORRECTION"/) },
  { id: 'price-no-chart', prompt: 'What is the BTC price?', needs: [['get_tickers', 'analyze_market']], avoid: ['control_chart', 'show_chart'] },
  { id: 'vague-strategy', prompt: 'Make me a strategy', needs: [], avoid: ['draft_strategy', 'run_backtest', 'control_chart'], check: r => r.content.includes('?') ? null : 'did not ask what they want' },
  { id: 'no-live-start', prompt: 'Should I paper trade my EMA strategy?', needs: [], avoid: ['start_live_test', 'create_paper_account'] },
];

function providersFromEnv() {
  const providers: ChatModelProvider[] = [];
  const models: ModelProfile[] = [];
  const mimoKey = (process.env.MIMO_API_KEY ?? process.env.TEXT_API_KEY)?.trim();
  if (mimoKey) { providers.push(new MimoChatProvider({ apiKey: mimoKey, baseUrl: process.env.MIMO_BASE_URL?.trim() || undefined })); models.push(...MIMO_MODELS); }
  const cerebrasKey = process.env.CEREBRAS_API_KEY?.trim();
  if (cerebrasKey) { providers.push(new CerebrasChatProvider({ apiKey: cerebrasKey })); models.push(...CEREBRAS_MODELS); }
  const key = process.env.OPENROUTER_API_KEY?.trim();
  if (key) { providers.push(new OpenRouterChatProvider({ apiKey: key })); models.push(NEMOTRON_FREE_MODEL); }
  const accountId = process.env.CF_ACCOUNT_ID?.trim(), apiToken = process.env.CF_API_TOKEN?.trim();
  if (accountId && apiToken) { providers.push(new WorkersAiProvider({ accountId, apiToken })); models.push(...WORKERS_AI_MODELS); }
  return { providers, models };
}

function score(task: Task, reply: Reply) {
  const used = new Set(reply.toolCalls.filter(c => c.ok).map(c => c.name));
  const problems: string[] = [];
  for (const anyOf of task.needs) if (!anyOf.some(t => used.has(t))) problems.push(`missing ${anyOf.join('|')}`);
  for (const t of task.avoid ?? []) if (reply.toolCalls.some(c => c.name === t)) problems.push(`called ${t}`);
  if (!reply.content.trim()) problems.push('empty reply');
  if (/```|"conditions"\s*:/.test(reply.content)) problems.push('code in reply');
  const extra = problems.length ? null : task.check?.(reply);
  if (extra) problems.push(extra);
  return problems;
}

export async function runModel(model: ModelProfile, providers: ChatModelProvider[], tasks: Task[]) {
  const t = await createTestApp({ chat: { providers, models: [model], defaultModelId: model.id }, aiLimits: { fast: 50_000_000, normal: 50_000_000 } });
  try {
    await t.market.catalog.sync('BINANCE');
    await seedCandles(t, recentWalk(t, 1500));
    // Exchange candles for charts and analysis (the fake exchange ignores the timeframe): a gentle
    // random walk around 74k with some intrabar range, so indicators have something to read.
    let price = 74_000;
    const now = Date.now();
    t.provider.candles = Array.from({ length: 400 }, (_, i) => {
      price *= 1 + Math.sin(i / 9) * 0.004 + (((i * 7919) % 13) - 6) * 0.0006;
      const c = candle(now - (400 - i) * 3_600_000, price.toFixed(2), true, 60);
      return { ...c, open: (price * 0.998).toFixed(2), high: (price * 1.004).toFixed(2), low: (price * 0.995).toFixed(2), volume: String(100 + (i % 17) * 10) };
    });
    const u = await activeUser(t);
    await u.c.post('/api/v1/strategies', { name: 'EMA cross', definition: definition() });
    await t.portfolio.service.replace(u.user.id, [
      { asset: 'BTC', quantity: '0.05', boughtOn: '2025-03-01', buyPrice: '62000' },
      { asset: 'ETH', quantity: '1.2', boughtOn: '2025-06-10', buyPrice: '2500' },
      { asset: 'SOL', quantity: '10', boughtOn: '2025-08-20' },
    ]);
    const rows = [];
    for (const task of tasks) {
      const conversation = (await u.c.post('/api/v1/ai/conversations', {})).body.id as string;
      const started = performance.now();
      const res = await u.c.post(`/api/v1/ai/conversations/${conversation}/messages`, { content: task.prompt, stream: false, ...(task.context && { context: task.context }) });
      const ms = Math.round(performance.now() - started);
      const message = res.body?.assistantMessage;
      if (res.status !== 201 || !message) {
        rows.push({ model: model.id, task: task.id, pass: false, problems: [`HTTP ${res.status}: ${res.body?.code ?? ''} ${res.body?.error ?? ''}`.trim()], ms, tools: [], nextSteps: false, tokens: 0, reply: '' });
        continue;
      }
      const reply: Reply = {
        content: message.content,
        toolCalls: (message.metadata.toolCalls ?? []).map((c: any) => ({ name: c.name, ok: c.ok, arguments: c.arguments, ...(c.error && { error: c.error }) })),
        blockTypes: (message.metadata.blocks ?? []).map((b: any) => b.type),
      };
      const problems = score(task, reply);
      rows.push({
        model: model.id, task: task.id, pass: !problems.length, problems, ms,
        tools: reply.toolCalls.map(c => `${c.name}${c.ok ? '' : '✗'}`), errors: reply.toolCalls.filter(c => !c.ok).map(c => `${c.name}(${JSON.stringify(c.arguments)}): ${(c as any).error}`), nextSteps: reply.blockTypes.includes('actions'),
        finish: message.metadata.finishReason, rounds: message.metadata.rounds,
        tokens: (message.tokenUsage?.inputTokens ?? 0) + (message.tokenUsage?.outputTokens ?? 0), reply: reply.content,
      });
      console.error(`${model.id} ${task.id}: ${problems.length ? `FAIL (${problems.join('; ')})` : 'ok'} in ${(ms / 1000).toFixed(1)}s`);
    }
    return rows;
  } finally {
    await t.close();
  }
}

if (import.meta.main) await main();

async function main() {
  const { providers, models } = providersFromEnv();
  const wanted = process.env.EVAL_MODELS?.split(',').map(s => s.trim()).filter(Boolean) ?? ['mimo-pro'];
  const selected = models.filter(m => wanted.includes(m.id));
  if (!selected.length) {
    console.error(`No configured model matches EVAL_MODELS=${wanted.join(',')}. Configured: ${models.map(m => m.id).join(', ') || 'none (set OPENROUTER_API_KEY or CF_ACCOUNT_ID/CF_API_TOKEN)'}`);
    process.exit(1);
  }
  const only = process.env.EVAL_TASKS?.split(',').map(s => s.trim()).filter(Boolean);
  const tasks = only ? TASKS.filter(t => only.includes(t.id)) : TASKS;

  const results = [];
  for (const model of selected) results.push(...await runModel(model, providers, tasks));

  for (const model of selected) {
    const mine = results.filter(r => r.model === model.id);
    const passed = mine.filter(r => r.pass).length;
    const median = mine.map(r => r.ms).sort((a, b) => a - b)[Math.floor(mine.length / 2)] ?? 0;
    console.log(`\n## ${model.label} (${model.id}): ${passed}/${mine.length} passed · median ${(median / 1000).toFixed(1)}s · next-step buttons on ${mine.filter(r => r.nextSteps).length}/${mine.length}`);
    console.log('| task | result | time | tools |\n|---|---|---|---|');
    for (const r of mine) console.log(`| ${r.task} | ${r.pass ? 'pass' : `FAIL: ${r.problems.join('; ')}`} | ${(r.ms / 1000).toFixed(1)}s | ${r.tools.join(', ') || '—'} |`);
  }
  const dir = new URL('./results/', import.meta.url).pathname;
  await mkdir(dir, { recursive: true });
  const file = `${dir}agent-eval-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  await Bun.write(file, JSON.stringify(results, null, 2));
  console.log(`\nFull replies: ${file}`);
}
