// Only the tools a turn needs are sent to the model; the rest can be loaded on demand.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { buildSystemPrompt, groupGuidance } from '../../src/modules/ai/domain/prompt';
import { groupOfTool, groupsForTurn, missingGroups, type ToolGroup } from '../../src/modules/ai/domain/tool-routing';
import { call, done, text } from '../helpers/fake-ai';
import { createTestApp } from '../helpers/test-app';
import { activeUser } from '../helpers/users';

const groups = (input: Parameters<typeof groupsForTurn>[0]) => [...groupsForTurn(input)].sort();
const persona = { responseStyle: 'BALANCED' as const, explanationLevel: 'INTERMEDIATE' as const, language: null, timezone: 'UTC' };
const NOW = new Date('2026-12-15T12:00:00Z');

describe('which tool groups a turn starts with', () => {
  test('a greeting or a price check needs none of the heavy groups', () => {
    expect(groups({ message: 'hi' })).toEqual([]);
    // A currency pair or gold brings the house method: instructions, no tools.
    expect(groups({ message: 'What is the price of EURUSD?' })).toEqual(['forex']);
    expect(groups({ message: 'What is the price of BTC?' })).toEqual([]);
    expect(groups({ message: 'Explain what a pip is' })).toEqual(['forex']);
    expect(groups({ message: 'Show me a chart of gold on the 4h with RSI' })).toEqual(['forex']);
  });

  test('the Chart page loads the terminal tools; the Backtest page the strategy tools', () => {
    expect(groups({ message: 'what do you see?', context: { mode: 'analysis', symbol: 'BTCUSDT', from: 'instrument' } })).toEqual(['terminal']);
    expect(groups({ message: 'hi', context: { terminal: { panels: [] } } })).toEqual(['terminal']);
    expect(groups({ message: 'explain this', context: { from: 'backtests', backtestId: '00000000-0000-4000-8000-0000000000aa' } })).toEqual(['strategy']);
    expect(groups({ message: 'how is it going', context: { from: 'live_test' } })).toEqual(['live', 'strategy']);
  });

  test('the words of the request load a group from any page', () => {
    expect(groups({ message: 'Buy 200 USDT of BTC on my paper account' })).toEqual(['terminal']);
    expect(groups({ message: 'set an alert at 46,000' })).toEqual(['terminal']);
    expect(groups({ message: 'Build an RSI strategy and backtest it' })).toEqual(['strategy']);
    expect(groups({ message: 'Does buying when price crosses above the EMA work? test it on 1h' })).toEqual(['strategy']);
    expect(groups({ message: 'Optimise the parameters with a walk-forward test' })).toEqual(['research', 'strategy']);
    expect(groups({ message: 'Run it live on a virtual account' })).toEqual(['live', 'strategy']);
  });

  test('a follow-up keeps the groups of the thread it continues', () => {
    expect(groups({ message: 'ok do it', recent: ['Build me a trend strategy for EURUSD', 'Here is a draft strategy…'] })).toEqual(['forex', 'strategy']);
    expect(groups({ message: 'and the second one?', hasRunCards: true })).toEqual(['strategy']);
    // Only the last few messages count: an old topic does not load its tools for ever.
    expect(groups({ message: 'thanks', recent: ['backtest my strategy', 'a', 'b', 'c', 'd'] })).toEqual([]);
  });

  test('every heavy tool belongs to a group, and the everyday ones to none', () => {
    for (const name of ['run_backtest', 'draft_strategy', 'analyze_backtest', 'replay_backtest']) expect(groupOfTool(name)).toBe('strategy');
    for (const name of ['run_research', 'import_backtest_dataset']) expect(groupOfTool(name)).toBe('research');
    for (const name of ['start_live_test', 'get_paper_account']) expect(groupOfTool(name)).toBe('live');
    for (const name of ['control_terminal', 'place_paper_order']) expect(groupOfTool(name)).toBe('terminal');
    for (const name of ['get_tickers', 'analyze_market', 'control_chart', 'track_range', 'show_chart', 'open_page', 'get_app_guide', 'remember', 'research_web', 'get_my_holdings', 'suggest_next_steps']) expect(groupOfTool(name)).toBeNull();
    for (const name of ['search_uploads', 'read_upload', 'view_pictures', 'search_journal']) expect(groupOfTool(name)).toBe('files');
    expect(missingGroups(new Set<ToolGroup>(['terminal']))).toEqual(['strategy', 'research', 'live', 'files', 'record', 'forex']);
  });

  test('everyday chart talk does not load the strategy or file tools', () => {
    expect(groups({ message: 'where should my stop loss and take profit go?' })).toEqual([]);
    expect(groups({ message: 'is this a good entry, or should I exit?' })).toEqual([]);
    expect(groups({ message: 'mark the previous day high and compare it with today' })).toEqual([]);
    expect(groups({ message: 'backtest this' })).toEqual(['strategy']);
    // A liquidity sweep is not a parameter sweep, and "important" is not an import.
    expect(groups({ message: 'wait for the sweep of the low, then the close back inside' })).not.toContain('research');
    expect(groups({ message: 'a sweep over the Asian high is important' })).not.toContain('research');
    expect(groups({ message: 'mark the important levels' })).not.toContain('strategy');
    expect(groups({ message: 'sweep the RSI length from 10 to 20' })).toEqual(['forex', 'research', 'strategy']);
    expect(groups({ message: 'I imported my own candles' })).toEqual(['research', 'strategy']);
  });

  test('files load with attached files, with files earlier in the chat, and when the words call for them', () => {
    expect(groups({ message: 'Explain this.', hasFiles: true })).toEqual(['files']);
    expect(groups({ message: 'Compare it with the screenshot I uploaded last week' })).toEqual(['files']);
    expect(groups({ message: 'what does my trading plan PDF say about risk?' })).toEqual(['files']);
    expect(groups({ message: 'BTC price?' })).toEqual([]);
  });
});

describe('the prompt follows the loaded groups', () => {
  test('sections for groups that are not loaded are left out, and the model is told how to load them', () => {
    const none = buildSystemPrompt(persona, { groups: new Set() });
    for (const title of ['## The trading terminal', '## Strategies', '## Historical backtesting and research', '## Live forward testing']) expect(none).not.toContain(title);
    expect(none).toContain('## Tools not loaded yet');
    expect(none).toContain('call load_tools with that group first');
    expect(none).toContain('## Charts and the app');
    // Nothing that changes between messages, so providers can cache it.
    expect(none).not.toContain('Current time:');

    const chart = buildSystemPrompt(persona, { groups: new Set<ToolGroup>(['terminal']) });
    expect(chart).toContain('## The trading terminal');
    expect(chart).not.toContain('## Strategies');
    expect(chart).toContain('Not loaded: strategy, research');
  });

  test('with every group loaded the prompt is the full one, with no loading note', () => {
    const all = buildSystemPrompt(persona, { groups: new Set<ToolGroup>(['terminal', 'strategy', 'research', 'live', 'files', 'record', 'forex']) });
    expect(all).toBe(buildSystemPrompt(persona));
    expect(all).not.toContain('Tools not loaded yet');
    expect(buildSystemPrompt(persona, { groups: new Set() }).length).toBeLessThan(all.length * 0.55);
  });

  test('a group loaded mid-answer brings its instructions with it', () => {
    expect(groupGuidance('strategy', persona)).toContain('## Strategies');
    expect(groupGuidance('strategy', persona)).toContain('## Historical backtesting and research');
    expect(groupGuidance('live', persona)).toContain('start_live_test');
    expect(groupGuidance('terminal', persona)).toContain('place_paper_order');
  });
});

describe('what is actually sent to the model', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let u: Awaited<ReturnType<typeof activeUser>>;
  beforeAll(async () => {
    t = await createTestApp();
    await t.market.catalog.sync('BINANCE');
    u = await activeUser(t);
  });
  afterAll(() => t.close());

  const names = (request: { tools?: unknown[] }) => ((request.tools ?? []) as any[]).map(x => x.name ?? x.function?.name);
  const size = (request: { tools?: unknown[]; messages: { content: unknown }[] }) => JSON.stringify(request.tools ?? []).length + String(request.messages[0]!.content).length;
  const ask = async (content: string, context?: object, ...script: Parameters<typeof t.model.script>) => {
    t.model.script(...(script.length ? script : [[text('Ok.'), done()]]));
    const id = (await u.c.post('/api/v1/ai/conversations', {})).body.id as string;
    const res = await u.c.post(`/api/v1/ai/conversations/${id}/messages`, { stream: false, content, ...(context && { context }) });
    expect(res.status).toBe(201);
    return res;
  };

  test('a plain question is sent with the everyday tools only: about a third of the full set', async () => {
    await ask('What is the price of BTC?');
    const plain = t.model.requests[0]!;
    expect(names(plain)).toEqual(expect.arrayContaining(['get_tickers', 'analyze_market', 'control_chart', 'open_page', 'load_tools']));
    for (const heavy of ['run_backtest', 'run_research', 'start_live_test', 'draft_strategy', 'place_paper_order']) expect(names(plain)).not.toContain(heavy);
    const plainSize = size(plain);

    await ask('Build a strategy, backtest it, optimise the parameters and run it live, and buy some BTC on my paper account, like the screenshot I uploaded');
    const everything = t.model.requests[0]!;
    expect(names(everything)).toEqual(expect.arrayContaining(['run_backtest', 'run_research', 'start_live_test', 'place_paper_order']));
    expect(plainSize).toBeLessThan(size(everything) * 0.4);
  });

  test('on the Chart page the terminal tools are there, the strategy ones are not', async () => {
    await ask('what do you think?', { mode: 'analysis', symbol: 'BTCUSDT', exchange: 'BINANCE', timeframe: '1h', from: 'instrument' });
    const sent = names(t.model.requests[0]!);
    expect(sent).toEqual(expect.arrayContaining(['control_chart', 'control_terminal', 'get_trading_account', 'place_paper_order', 'track_range', 'load_tools']));
    expect(sent).not.toContain('run_backtest');
    expect(String(t.model.requests[0]!.messages[0]!.content)).toContain('## The trading terminal');
  });

  test('load_tools adds a group for the next step of the same answer, with its instructions', async () => {
    const res = await ask('can you check that idea for me',
      undefined,
      [call('load_tools', { groups: ['strategy'] }), done(100, 10, 'tool_calls')],
      [text('Loaded.'), done()],
    );
    expect(names(t.model.requests[0]!)).not.toContain('run_backtest');
    expect(names(t.model.requests[1]!)).toEqual(expect.arrayContaining(['run_backtest', 'draft_strategy', 'analyze_backtest', 'load_tools']));
    expect(names(t.model.requests[1]!)).not.toContain('run_research');
    const result = JSON.parse(t.model.requests[1]!.messages.find(m => m.role === 'tool')!.content as string);
    expect(result.loaded).toEqual(['strategy']);
    expect(result.instructions).toContain('## Strategies');
    expect(res.body.assistantMessage.metadata.toolCalls).toMatchObject([{ name: 'load_tools', ok: true }]);
  });

  test('a tool the model calls without having been offered it still runs', async () => {
    // Models sometimes call a tool they remember from earlier in the conversation.
    const res = await ask('hello', undefined, [call('get_backtesting_capabilities', {}), done(100, 10, 'tool_calls')], [text('Here.'), done()]);
    expect(res.body.assistantMessage.metadata.toolCalls).toMatchObject([{ name: 'get_backtesting_capabilities', ok: true }]);
  });
});
