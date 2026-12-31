// Which tools a turn needs. The assistant has more than forty tools, and their definitions are most
// of what is sent to the model on every step of every reply: about 21,000 tokens, more than half of
// it the strategy, research and live-test tools, which a price check or a chart question never
// uses. Sending them anyway made each step slow and used up the free models' allowances.
//
// So tools are in groups, and a turn starts with the groups its page and its words call for. The
// model can always ask for another group (load_tools), so nothing is out of reach; it only costs
// one extra step when the guess was wrong.
import { isForexPair } from './market-symbol';
import type { ClientTurnContext } from './turn-context';

export const TOOL_GROUPS = ['terminal', 'strategy', 'research', 'live', 'files', 'record', 'forex'] as const;
export type ToolGroup = (typeof TOOL_GROUPS)[number];

/** Tools not listed here are always offered (prices, analysis, charts, app guide, memory, lessons, web, pages). */
const GROUP_OF: Record<string, ToolGroup> = {
  control_terminal: 'terminal', get_trading_account: 'terminal', place_paper_order: 'terminal', cancel_paper_orders: 'terminal', close_paper_position: 'terminal',

  draft_strategy: 'strategy', run_backtest: 'strategy', analyze_backtest: 'strategy', get_backtest: 'strategy', list_backtests: 'strategy',
  manage_backtest: 'strategy', resolve_backtest_period: 'strategy', get_backtesting_capabilities: 'strategy', get_strategy: 'strategy',
  list_strategies: 'strategy', replay_backtest: 'strategy',

  run_research: 'research', get_research: 'research', list_research: 'research', cancel_research: 'research',
  list_backtest_datasets: 'research', inspect_backtest_dataset: 'research', import_backtest_dataset: 'research',

  start_live_test: 'live', control_live_test: 'live', get_live_test: 'live', list_live_tests: 'live',
  list_paper_accounts: 'live', create_paper_account: 'live', get_paper_account: 'live',

  search_uploads: 'files', read_upload: 'files', view_pictures: 'files', search_journal: 'files',

  review_my_trading: 'record', set_insight_status: 'record', search_past_chats: 'record', read_past_chat: 'record',
};

export const groupOfTool = (name: string): ToolGroup | null => GROUP_OF[name] ?? null;

export const GROUP_LABEL: Record<ToolGroup, string> = {
  terminal: 'the trading terminal: panels, price alerts, watchlist, chart layouts and the paper account (orders, positions)',
  strategy: 'strategies and backtests: drafting a strategy, running, reading, analysing and replaying backtests',
  research: 'research runs: parameter sweeps, walk-forward and out-of-sample tests, and imported datasets',
  live: 'live forward tests: running a strategy on a virtual account in real time, and those accounts',
  files: 'files and pictures: what the user uploaded before (charts, screenshots, PDFs, CSVs) and their trading journals with trade screenshots',
  record: 'their own record: their replay practice trades with the patterns the app noticed in them, and what was said in their earlier chats with you',
  // No tools of its own: the house method (domain/house-lessons), for the tools that are always there.
  forex: 'the house method for reading and marking forex and gold; load it before you analyse or mark one, unless "House method" is already in your instructions',
};

/**
 * Words that call for a group, looked for in what the user wrote (this message and the few before
 * it), never in the assistant's replies. Everyday chart talk (entry, stop loss, previous high) is
 * left out: it loaded thousands of tokens of tools that the question did not need.
 */
const WORDS: Record<ToolGroup, RegExp> = {
  terminal: /\b(order|orders|buy|sell|sold|bought|position|positions|holding|alert|alerts|notify|watch ?list|star|panel|order ?book|depth|time (and|&) sales|flow radar|journal|layout|grid|side by side|charts? (on|in)|theme|dark mode|light mode|paper (account|trade|trading|order)|ticket|terminal|close (my|the|it|out)|cancel|equity|balance|agent)\b/i,
  strategy: /\b(back ?test\w*|back-test\w*|strateg\w+|test (it|this|that|the|my|a|an)\b|tested|win rate|drawdown|sharpe|sortino|profit factor|expectancy|monte carlo|robust\w*|replay|equity curve|trades? (list|of the run)|crossover|crosses|trailing)\b/i,
  // A bare "sweep" is a liquidity sweep (forex, below), and "important" is not an import: each loaded about
  // 13,000 tokens of research and strategy tools into chats that never used them.
  research: /\b(research run|walk[- ]?forward|out[- ]of[- ]sample|in[- ]sample|parameter\w*|sweep(?:ing)? (?:(?:over|across|through) )?(?:(?:the|my|different) )?(?:settings|values|rsi|sma|ema|macd|periods?|lengths?|inputs?)|optimi[sz]\w*|experiment\w*|dataset\w*|import(?:s|ed|ing)?|csv|grid search|overfit\w*)\b/i,
  files: /\b(upload\w*|attach\w*|screen ?shot\w*|pdf\w*|document\w*|files?|pictures?|images?|photos?|snapshots?|last (time|week|month)|journal\w*|my (notes|plan|trades|setups?)|trading plan|statement)\b/i,
  // How they are doing, or something said in another chat. "My trades" also loads files: a journal may hold the answer.
  record: /\b(review|debrief|how (am|was|did) i\b|how('?s| is) my (trading|performance)|my (trades|trading(?! plan)|results?|performance|record|mistakes?|weak\w*|strengths?|habits?|patterns?|progress|win rate|losses|stats)|what (should|do) i (work on|practi[sc]e|improve)|break\w* my (own )?rules?|replay (session|trades?)|practice (session|trades?)|last session|earlier chat|previous (chat|conversation)|we (talked|spoke|discussed|said)|you (said|told|mentioned|suggested)|(talked|spoke|discussed|told you) (about|before|earlier)|do you remember|remember when|that's me|not right|is this me)\b/i,
  forex: /\b(forex|fx|gold|xau(usd)?|pips?|(eur|gbp|aud|nzd|usd|chf|cad|jpy)[ /-]?(usd|jpy|chf|cad|gbp|aud|nzd|eur|inr)|euro|cable|pd[hl]|bos|choch|sweeps?|swept|liquidity|(asian?|london|tokyo|new york|ny) (session|range|high|low|open)|break of structure|change of character|supply|demand|premium|discount)\b/i,
  live: /\b(live (test|run|trading|forward)|(?<!walk[- ])forward[- ]?test\w*|paper (test|strategy|strategies)|virtual account|run it live|go live|deploy\w*|automat\w+|running strateg\w+|pause|resume)\b/i,
};

export type RoutingInput = {
  context?: ClientTurnContext;
  /** The message being answered. */
  message: string;
  /** What the user wrote in the last few messages, newest last. */
  recent?: string[];
  /** Whether earlier replies in this conversation left run or strategy cards. */
  hasRunCards?: boolean;
  /** Whether this message or an earlier one in the conversation came with files. */
  hasFiles?: boolean;
  /** Whether a pattern the app noticed is waiting for the user's yes or no (the assistant may raise it). */
  hasNewInsights?: boolean;
};

/** The groups a turn starts with. Errs on the side of loading: a wrongly loaded group only costs tokens. */
export function groupsForTurn(input: RoutingInput): Set<ToolGroup> {
  const groups = new Set<ToolGroup>();
  const c = input.context ?? {};
  // Where the user is.
  if (c.terminal || c.tracking || c.from === 'instrument' || c.mode === 'analysis') groups.add('terminal');
  if (c.backtestId || c.backtestReplay || c.from === 'backtests' || c.from === 'backtest_result') groups.add('strategy');
  if (c.from === 'research') { groups.add('research'); groups.add('strategy'); }
  if (c.from === 'live_test') { groups.add('live'); groups.add('strategy'); }
  if (c.exchange === 'FOREX' || (c.symbol && isForexPair(c.symbol))) groups.add('forex');
  if (input.hasRunCards) groups.add('strategy');
  if (input.hasFiles) groups.add('files');
  if (input.hasNewInsights) groups.add('record');
  // What they are talking about: this message, and the thread it continues.
  const text = [input.message, ...(input.recent ?? []).slice(-4)].join('\n');
  for (const group of TOOL_GROUPS) if (WORDS[group].test(text)) groups.add(group);
  // Research and live tests work on strategies.
  if (groups.has('research') || groups.has('live')) groups.add('strategy');
  return groups;
}

export const missingGroups = (loaded: ReadonlySet<ToolGroup>): ToolGroup[] => TOOL_GROUPS.filter(g => !loaded.has(g));
