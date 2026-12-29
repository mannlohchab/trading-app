// Structured assistant responses. Data blocks are built by the server from tool results, never
// from model text, so cards always show real observed values.

export type MarkdownBlock = { type: 'markdown'; text: string };
export type TickerBlock = { type: 'ticker'; data: Record<string, unknown> };
export type MarketAnalysisBlock = { type: 'market_analysis'; data: Record<string, unknown> };
export type MarketListBlock = { type: 'market_list'; title: string; data: Record<string, unknown>[] };
export type StrategyDraftBlock = {
  type: 'strategy_draft';
  /** Stable id within the message; used to save the draft. */
  draftId: string;
  draft: Record<string, unknown>;
  /** Plain-language rules for display. */
  summary: string[];
  /** Set once saved. */
  savedStrategyId?: string;
};
import type { ChartData } from './chart';
import type { ChartDrawingSpec, MarkTag } from './chart-annotations';

export type ChartBlock = { type: 'chart'; data: ChartData };

/** Indicators the web chart can draw, with their parameter order. */
export const CHART_INDICATORS = ['VOL', 'MA', 'EMA', 'BOLL', 'RSI', 'MACD'] as const;
export type ChartIndicator = (typeof CHART_INDICATORS)[number];
export const CHART_STYLES = ['candles', 'hollow', 'bars', 'line', 'area'] as const;

/**
 * A change the assistant makes to the user's live chart. The web app applies it as the reply
 * streams and offers undo, shows it as a live chart in the chat, and opens the Chart page only
 * when `open` is set; drawings come from real candles.
 */
export type ChartCommandBlock = {
  type: 'chart_command';
  data: {
    exchange: string;
    symbol: string;
    timeframe?: string;
    chartType?: (typeof CHART_STYLES)[number];
    indicators?: { add?: { id: ChartIndicator; params?: number[] }[]; remove?: ChartIndicator[]; only?: boolean };
    /** Erased before anything is drawn: the AI's own marks (optionally only some kinds), or every drawing. */
    removeDrawings?: { scope: 'ai' | 'all'; marks?: MarkTag[] };
    drawings?: ChartDrawingSpec[];
    /** Take the user to the Chart page too (they asked to open it); otherwise it stays in the chat. */
    open?: boolean;
    /** Active tracking: the range the app now watches on this pair and timeframe (track_range). */
    tracking?: { low: number; high: number; lastClose: number };
    /** Plain-language list of what changed, shown on the card and the undo toast. */
    summary: string[];
  };
};

/** The trading terminal's tool panels (one at a time, next to the right rail) and its blotter tabs. */
export const TERMINAL_TOOLS = ['watchlist', 'order_book', 'alerts', 'flow_radar', 'objects', 'journal', 'community'] as const;
export const BLOTTER_TABS = ['positions', 'open_orders', 'stop_orders', 'fills', 'order_history', 'screener'] as const;
export const CHART_GRIDS = ['1', '2h', '2v', '4', '6', '8'] as const;

/**
 * Changes to the trading terminal around the chart: panels, price alerts, the watchlist, the chart
 * grid and saved layouts, the theme. Alerts, the watchlist and layouts live in the user's browser,
 * so the app applies these as the reply streams. `refreshAccount` follows a paper order, a cancel or
 * a close made on the server: the app reloads the account so the blotter shows it.
 */
export type TerminalCommandBlock = {
  type: 'terminal_command';
  data: {
    panels?: { orderTicket?: boolean; tool?: (typeof TERMINAL_TOOLS)[number] | null; blotter?: (typeof BLOTTER_TABS)[number] | null };
    alerts?: { add?: { symbol: string; condition: 'above' | 'below'; price: number }[]; remove?: { symbol: string; price?: number }[] };
    watchlist?: { add?: string[]; remove?: string[] };
    layout?: { grid?: (typeof CHART_GRIDS)[number]; charts?: { symbol: string; timeframe?: string }[]; save?: string; apply?: string };
    theme?: 'dark' | 'light';
    refreshAccount?: boolean;
    /** Take the user to the Chart page (the terminal) when they are elsewhere. */
    open?: boolean;
    /** Plain-language list of what changed, shown on the card. */
    summary: string[];
  };
};

/** Pages of the web app the assistant can open. */
export const APP_PAGES = ['home', 'market', 'chart', 'backtest', 'portfolio', 'news', 'calendar', 'community'] as const;
export type AppPage = (typeof APP_PAGES)[number];
export type NavigateBlock = {
  type: 'navigate';
  data: {
    page: AppPage; symbol?: string; exchange?: string; timeframe?: string; backtestId?: string;
    /** Page backtest with a backtestId: replay the run on its page, from a moment (ISO time) or a trade. */
    replay?: { at?: string; trade?: number; play: boolean; speed?: number };
  };
};
export type DisclaimerBlock = { type: 'disclaimer'; text: string };

/** Persisted research or live virtual strategy; the client refreshes status by owner-scoped id. */
export type ResearchRunBlock = {
  type: 'research_run';
  data: {
    kind: 'backtest' | 'experiment' | 'paper'; id: string; status: string; title: string;
    market?: { exchange?: string; symbol?: string; timeframe?: string };
    range?: { start: number; end: number };
    summary?: Record<string, unknown>;
    message?: string;
  };
};

/** Engine-backed backtest summary for in-chat cards (preview or completed job). */
export type BacktestResultBlock = {
  type: 'backtest_result';
  data: {
    /** Present when a persisted job was created; absent for unsaved previews. */
    backtestId?: string;
    saved: boolean;
    market: { exchange: string; symbol: string; timeframe: string };
    range: { start: number; end: number };
    metrics: Record<string, unknown>;
    warnings: { code: string; message: string }[];
    trades: Record<string, unknown>[];
    equityCurve: { time: number; equity: string }[];
    engine: { name: string; version: string; revision?: string };
  };
};

/**
 * The full testing analysis of a finished saved backtest: score, verdict, headline numbers and the
 * robustness checks. The Backtest page shows the complete report (charts, monthly returns, Monte
 * Carlo) for `backtestId`.
 */
export type BacktestAnalysisBlock = {
  type: 'backtest_analysis';
  data: {
    backtestId: string;
    title: string;
    market: { exchange?: string; symbol?: string; timeframe?: string };
    range: { start: number; end: number };
    score: number;
    verdict: string;
    headline: string;
    stats: Record<string, number | null>;
    checks: { label: string; status: 'pass' | 'warn' | 'fail' }[];
  };
};

/** Screens a suggested action can open. Each maps to one app route (app/src/lib/aiActions.ts). */
export const ACTION_SCREENS = [
  'markets', 'market', 'instrument', 'backtests', 'backtest_result', 'research', 'live_test',
  'holdings', 'paper_portfolio', 'settings', 'calendar', 'community', 'compose_post', 'news',
] as const;
export type ActionScreen = (typeof ACTION_SCREENS)[number];
export type ActionTarget = { screen: ActionScreen; symbol?: string; timeframe?: string; id?: string };

/** A button under the answer: open a screen, or send a follow-up question as the user. */
export type SuggestedAction =
  | { kind: 'open'; label: string; target: ActionTarget }
  | { kind: 'ask'; label: string; prompt: string };
export type ActionsBlock = { type: 'actions'; items: SuggestedAction[] };

/** A note under the answer: the assistant learned, updated, forgot or followed one of the user's lessons (domain/lessons). */
export type LessonBlock = {
  type: 'lesson';
  data: { id: string; kind: 'STRATEGY' | 'CORRECTION' | 'STYLE' | 'TERM'; title: string; action: 'learned' | 'updated' | 'forgotten' | 'used' };
};

export type ResponseBlock =
  | ActionsBlock
  | MarkdownBlock
  | TickerBlock
  | MarketAnalysisBlock
  | MarketListBlock
  | ChartBlock
  | StrategyDraftBlock
  | BacktestResultBlock
  | ResearchRunBlock
  | BacktestAnalysisBlock
  | ChartCommandBlock
  | TerminalCommandBlock
  | NavigateBlock
  | LessonBlock
  | DisclaimerBlock;

export const DISCLAIMER =
  'Educational information only, not investment advice. Strategies are for paper trading and research; past performance does not guarantee future results.';

/** Final block order: answer text first, then data cards, then drafts/backtests, then next steps, then the disclaimer. */
export function assembleBlocks(text: string, dataBlocks: ResponseBlock[]): ResponseBlock[] {
  const rank: Record<ResponseBlock['type'], number> = {
    markdown: 0, chart_command: 1, terminal_command: 1, ticker: 1, market_list: 1, chart: 1, market_analysis: 2,
    strategy_draft: 3, backtest_result: 3, research_run: 3, backtest_analysis: 3, navigate: 4, lesson: 4, actions: 4, disclaimer: 5,
  };
  const blocks: ResponseBlock[] = [];
  if (text.trim()) blocks.push({ type: 'markdown', text: text.trim() });
  blocks.push(...dataBlocks.sort((a, b) => rank[a.type] - rank[b.type]));
  blocks.push({ type: 'disclaimer', text: DISCLAIMER });
  return blocks;
}
