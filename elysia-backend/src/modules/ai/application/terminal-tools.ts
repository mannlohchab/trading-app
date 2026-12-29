// Tools that operate the trading terminal (the Chart page) for the user: its paper account (the
// order ticket and the blotter), and everything around the chart that lives in their browser
// (tool panels, price alerts, the watchlist, the chart grid and saved layouts, the theme).
// Orders run on the server against the paper-trading engine; the rest is sent to the app as a
// terminal_command block, which it applies as the reply streams.
import { z } from 'zod';
import { BLOTTER_TABS, CHART_GRIDS, TERMINAL_TOOLS, type TerminalCommandBlock } from '../domain/blocks';
import { normalizeSymbol } from '../domain/market-symbol';
import { CHART_TIMEFRAMES } from './app-control-tools';
import { defineTool, ToolInputError, type AssistantTool } from './tool-definition';
import type { LiveTestingGateway } from '../infrastructure/live-testing.gateway';

/** Orders, cancels and closes the assistant may make in one answer. */
const MAX_TRADES_PER_TURN = 3;

const symbol = z.string().min(2).max(30).describe('Pair, base + quote with no separator, e.g. BTCUSDT');
const TOOL_LABEL: Record<(typeof TERMINAL_TOOLS)[number], string> = {
  watchlist: 'Watchlist', order_book: 'Order book', alerts: 'Price alerts', flow_radar: 'Flow radar', objects: 'Objects & data', journal: 'Trade journal', community: 'Community',
};
const TAB_LABEL: Record<(typeof BLOTTER_TABS)[number], string> = {
  positions: 'Positions', open_orders: 'Open orders', stop_orders: 'Stop orders', fills: 'Fills', order_history: 'Order history', screener: 'Screener',
};
const GRID_LABEL: Record<(typeof CHART_GRIDS)[number], string> = { '1': 'one chart', '2h': 'two charts side by side', '2v': 'two charts stacked', '4': 'four charts', '6': 'six charts', '8': 'eight charts' };

const controlTerminalArgs = z.strictObject({
  openTool: z.enum(TERMINAL_TOOLS).optional().describe('Open one of the terminal\'s tool panels: watchlist, order_book (depth and time & sales), alerts, flow_radar (large trades), objects (data window and the drawings on the chart), journal (notes on paper trades), community'),
  closeTool: z.boolean().optional().describe('true to close the open tool panel'),
  orderTicket: z.boolean().optional().describe('true opens the order ticket (buy / sell panel), false closes it'),
  blotter: z.enum([...BLOTTER_TABS, 'closed']).optional().describe('Show a tab of the paper-trading panel under the chart (positions, open_orders, stop_orders, fills, order_history, screener), or "closed" to collapse it'),
  addAlerts: z.array(z.strictObject({ symbol, condition: z.enum(['above', 'below']), price: z.number().positive() })).max(8).optional()
    .describe('Price alerts to set: the app notifies the user when the pair crosses above / below the price. Use prices from this turn\'s analysis or the user\'s words.'),
  removeAlerts: z.array(z.strictObject({ symbol, price: z.number().positive().optional().describe('Omit to remove every alert on the pair') })).max(8).optional(),
  watchlistAdd: z.array(symbol).max(12).optional().describe('Pairs to star (add to the watchlist)'),
  watchlistRemove: z.array(symbol).max(12).optional(),
  grid: z.enum(CHART_GRIDS).optional().describe('Charts on screen: 1, 2h (two side by side), 2v (two stacked), 4, 6 or 8'),
  charts: z.array(z.strictObject({ symbol, timeframe: z.enum(CHART_TIMEFRAMES).optional() })).max(8).optional()
    .describe('What each chart of the grid shows, in order (first is top-left). With no grid given, the smallest grid that fits them is used.'),
  saveLayout: z.string().min(1).max(40).optional().describe('Save the current chart grid under this name'),
  applyLayout: z.string().min(1).max(40).optional().describe('Load a layout the user saved, by its name (listed in "This user right now")'),
  theme: z.enum(['dark', 'light']).optional(),
});

const smallestGrid = (count: number): (typeof CHART_GRIDS)[number] => (count <= 1 ? '1' : count === 2 ? '2h' : count <= 4 ? '4' : count <= 6 ? '6' : '8');

/**
 * Runs a paper-trading call. Its refusals (an unknown pair, nothing to sell, no live price, too
 * small a size) reach the model as the reason, so it can tell the user or correct itself.
 */
async function trading<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ToolInputError) throw error;
    if (error instanceof z.ZodError) throw new ToolInputError(error.issues.map(i => `${i.path.length ? `${i.path.join('.')}: ` : ''}${i.message}`).join('; '));
    if (error instanceof Error && (error.name === 'PaperError' || 'code' in error)) throw new ToolInputError(error.message);
    throw error;
  }
}

export function createTerminalTools(liveTesting?: { gateway: LiveTestingGateway; userId: string; accountId?: string }): AssistantTool[] {
  let trades = 0;
  const tradeGuard = () => {
    if (trades >= MAX_TRADES_PER_TURN) throw new ToolInputError(`At most ${MAX_TRADES_PER_TURN} orders, cancels or closes per answer.`);
    trades++;
  };
  const accountBlock = (summary: string[], blotter: (typeof BLOTTER_TABS)[number]): TerminalCommandBlock =>
    ({ type: 'terminal_command', data: { refreshAccount: true, panels: { blotter }, summary } });

  const tools: AssistantTool[] = [
    defineTool(
      'control_terminal',
      'Operate the trading terminal around the chart for the user: open or close its tool panels (watchlist, order book, price alerts, flow radar, objects, trade journal, community), the order ticket and the paper-trading panel\'s tabs; set or remove price alerts; add or remove watchlist pairs; change how many charts are on screen and what each shows; save or load a named layout; switch the dark / light theme. The app applies it at once and takes the user to the Chart page if they are elsewhere. Use it whenever the user asks for one of these, and when a step of your own plan needs it (e.g. an alert at the level you just marked). For the chart itself (pair, timeframe, indicators, drawings) use control_chart; for orders use place_paper_order.',
      controlTerminalArgs,
      async args => {
        const summary: string[] = [];
        const data: TerminalCommandBlock['data'] = { summary, open: true };
        if (args.openTool && args.closeTool) throw new ToolInputError('Give openTool or closeTool, not both.');

        const panels: NonNullable<TerminalCommandBlock['data']['panels']> = {};
        if (args.openTool) { panels.tool = args.openTool; summary.push(`Opened ${TOOL_LABEL[args.openTool]}`); }
        if (args.closeTool) { panels.tool = null; summary.push('Closed the tool panel'); }
        if (args.orderTicket !== undefined) { panels.orderTicket = args.orderTicket; summary.push(args.orderTicket ? 'Opened the order ticket' : 'Closed the order ticket'); }
        if (args.blotter) {
          panels.blotter = args.blotter === 'closed' ? null : args.blotter;
          summary.push(args.blotter === 'closed' ? 'Collapsed the paper-trading panel' : `Showing ${TAB_LABEL[args.blotter]}`);
        }
        if (Object.keys(panels).length) data.panels = panels;

        const add = (args.addAlerts ?? []).map(a => ({ symbol: normalizeSymbol(a.symbol), condition: a.condition, price: a.price }));
        const remove = (args.removeAlerts ?? []).map(a => ({ symbol: normalizeSymbol(a.symbol), ...(a.price !== undefined && { price: a.price }) }));
        if (add.length || remove.length) {
          data.alerts = { ...(add.length && { add }), ...(remove.length && { remove }) };
          for (const a of add) summary.push(`Alert: ${a.symbol} ${a.condition} ${a.price}`);
          for (const a of remove) summary.push(a.price === undefined ? `Removed the ${a.symbol} alerts` : `Removed the ${a.symbol} alert at ${a.price}`);
          // The alerts list is where the user sees them.
          if (add.length && !args.openTool && !args.closeTool) data.panels = { ...data.panels, tool: 'alerts' };
        }

        const star = [...new Set((args.watchlistAdd ?? []).map(normalizeSymbol))];
        const unstar = [...new Set((args.watchlistRemove ?? []).map(normalizeSymbol))].filter(s => !star.includes(s));
        if (star.length || unstar.length) {
          data.watchlist = { ...(star.length && { add: star }), ...(unstar.length && { remove: unstar }) };
          if (star.length) summary.push(`Added ${star.join(', ')} to the watchlist`);
          if (unstar.length) summary.push(`Removed ${unstar.join(', ')} from the watchlist`);
        }

        if (args.saveLayout && args.applyLayout) throw new ToolInputError('Save a layout or load one, not both in one call.');
        const charts = (args.charts ?? []).map(c => ({ symbol: normalizeSymbol(c.symbol), ...(c.timeframe && { timeframe: c.timeframe }) }));
        const grid = args.grid ?? (charts.length ? smallestGrid(charts.length) : undefined);
        if (grid || charts.length || args.saveLayout || args.applyLayout) {
          if (grid && charts.length > Number(grid[0])) throw new ToolInputError(`A ${grid} grid shows ${grid[0]} chart${grid[0] === '1' ? '' : 's'}; ${charts.length} were given.`);
          data.layout = { ...(grid && { grid }), ...(charts.length && { charts }), ...(args.saveLayout && { save: args.saveLayout.trim() }), ...(args.applyLayout && { apply: args.applyLayout.trim() }) };
          if (args.applyLayout) summary.push(`Loaded the layout “${args.applyLayout.trim()}”`);
          if (grid) summary.push(`Layout: ${GRID_LABEL[grid]}`);
          if (charts.length) summary.push(`Charts: ${charts.map(c => `${c.symbol}${c.timeframe ? ` ${c.timeframe}` : ''}`).join(', ')}`);
          if (args.saveLayout) summary.push(`Saved the layout as “${args.saveLayout.trim()}”`);
        }
        if (args.theme) { data.theme = args.theme; summary.push(`${args.theme === 'dark' ? 'Dark' : 'Light'} theme`); }

        if (!summary.length) throw new ToolInputError('Nothing to change: give at least one of the options.');
        return {
          result: { appliedInTheApp: true, changes: summary, note: 'The app applies these on the user\'s terminal now. Alerts, the watchlist and layouts are stored in their browser; what they hold is listed in "This user right now" on the next message.' },
          blocks: [{ type: 'terminal_command', data }],
        };
      },
      { terminal: true },
    ),
  ];

  if (!liveTesting) return tools;
  // `accountId`: the paper account selected in the app; the gateway checks it belongs to the user.
  const { gateway, userId, accountId } = liveTesting;

  tools.push(
    defineTool(
      'get_trading_account',
      'Read the user\'s paper-trading account on the terminal: cash, available balance, equity, profit and loss, every open position with its entry, mark and unrealized P/L, and the working (open, limit and stop) orders with their ids. Call it before sizing, selling, cancelling or closing, and whenever they ask how their paper trades are doing.',
      z.strictObject({}),
      async () => ({ result: await trading(() => gateway.terminalPortfolio(userId, accountId)) }),
    ),
    defineTool(
      'place_paper_order',
      'Place a paper order on the trading terminal for the user (virtual money, Binance USDT pairs, spot-style: buy to open or add, sell to reduce or exit; no shorts). Market fills at the live price; limit rests at `price`; stop triggers at `stopPrice` (a sell stop below the price protects a holding, a buy stop above it enters on a breakout). Size with exactly one of amountUsdt, quantity (base asset) or sellPercent (share of the holding). ONLY call this when the user asked you, in this conversation, to place, buy, sell or trade, or approved a plan you proposed; never on your own initiative. After it, say exactly what was placed and at what price.',
      z.strictObject({
        symbol,
        side: z.enum(['buy', 'sell']),
        type: z.enum(['market', 'limit', 'stop']).default('market'),
        amountUsdt: z.number().positive().max(10_000_000).optional().describe('Order value in USDT'),
        quantity: z.number().positive().optional().describe('Size in the base asset, e.g. 0.01 (BTC)'),
        sellPercent: z.number().positive().max(100).optional().describe('Sells only: this share of the position, 100 = all of it'),
        price: z.number().positive().optional().describe('Limit price (limit orders only)'),
        stopPrice: z.number().positive().optional().describe('Trigger price (stop orders only)'),
      }),
      async args => {
        tradeGuard();
        const pair = normalizeSymbol(args.symbol);
        const result = await trading(() => gateway.placeTerminalOrder(userId, {
          symbol: pair, side: args.side === 'buy' ? 'BUY' : 'SELL', type: args.type === 'market' ? 'MARKET' : args.type === 'limit' ? 'LIMIT' : 'STOP_MARKET',
          ...(args.amountUsdt !== undefined && { amount: args.amountUsdt }),
          ...(args.quantity !== undefined && { quantity: args.quantity }),
          ...(args.sellPercent !== undefined && { sellPercent: args.sellPercent }),
          ...(args.price !== undefined && { price: args.price }),
          ...(args.stopPrice !== undefined && { stopPrice: args.stopPrice }),
        }, accountId));
        const o = result.order;
        const filled = o.status === 'FILLED' || o.status === 'PARTIALLY_FILLED';
        const [done, todo] = args.side === 'buy' ? ['Bought', 'Buy'] : ['Sold', 'Sell'];
        const line = o.status === 'REJECTED'
          ? `Order rejected: ${o.rejectReason ?? 'no reason given'}`
          : filled
            ? `${done} ${o.filledQuantity} ${pair} at ${o.averageFillPrice}`
            : `${todo} ${o.quantity} ${pair} · ${args.type === 'limit' ? `limit ${o.price}` : args.type === 'stop' ? `stop at ${o.stopPrice}` : 'market'}, waiting`;
        return { result, blocks: [accountBlock([line], filled ? 'positions' : args.type === 'stop' ? 'stop_orders' : args.type === 'limit' ? 'open_orders' : 'order_history')] };
      },
    ),
    defineTool(
      'cancel_paper_orders',
      'Cancel working paper orders on the terminal: one by orderId (from get_trading_account), every working order of a pair (symbol), or all of them (no arguments). Only when the user asked for it.',
      z.strictObject({ orderId: z.uuid().optional(), symbol: symbol.optional() }),
      async args => {
        tradeGuard();
        const result = await trading(() => gateway.cancelTerminalOrders(userId, { ...(args.orderId && { orderId: args.orderId }), ...(args.symbol && { symbol: normalizeSymbol(args.symbol) }) }, accountId));
        const n = result.cancelled.length;
        return { result, blocks: [accountBlock([n ? `Cancelled ${n} order${n === 1 ? '' : 's'}` : 'No working orders to cancel'], 'order_history')] };
      },
    ),
    defineTool(
      'close_paper_position',
      'Close the user\'s whole open paper position in a pair at the market price. Only when the user asked to close or exit it. For a partial exit use place_paper_order with side sell and sellPercent.',
      z.strictObject({ symbol }),
      async args => {
        tradeGuard();
        const pair = normalizeSymbol(args.symbol);
        const result = await trading(() => gateway.closeTerminalPosition(userId, pair, accountId));
        return { result, blocks: [accountBlock([`Closed the ${pair} position`], 'fills')] };
      },
    ),
  );
  return tools;
}
