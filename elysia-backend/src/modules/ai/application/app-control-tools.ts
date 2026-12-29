// Tools that drive the TradingGurukul web app for the user: change the chart on their screen (pair,
// timeframe, style, indicators, marked levels and trendlines) and open pages. They return blocks
// the app executes as the reply streams (with undo); marks are computed from real candles.
import { z } from 'zod';
import { APP_PAGES, CHART_INDICATORS, CHART_STYLES, type ChartCommandBlock, type TerminalCommandBlock } from '../domain/blocks';
import {
  type MarkTag,
  DRAWING_KINDS,
  DRAWING_POINTS,
  derivePlan,
  fibDrawing,
  fibSwing,
  levelDrawings,
  zoneDrawings,
  positionDrawing,
  positionPlanIssue,
  rewardToRisk,
  rangeDrawings,
  supportResistance,
  trackingRange,
  trendlineAt,
  trendlineDrawings,
  trendlines,
  type AnnotationCandle,
  type ChartDrawingSpec,
} from '../domain/chart-annotations';
import { AI_EXCHANGES, normalizeSymbol, resolveExchange } from '../domain/market-symbol';
import { previousDay } from '../domain/previous-day';
import { extremes, flatLine, marketStructure, sessionDays, sessionFacts, structureFacts, breakDrawing } from '../domain/market-structure';
import { defineTool, ToolInputError, type AssistantTool } from './tool-definition';
import type { MarketGateway } from './tools';

/** Timeframes the web chart offers. */
export const CHART_TIMEFRAMES = ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w'] as const;
/** Candles read to find swings and trendlines. */
const MARK_CANDLES = 200;
/** Chart changes per answer: one per pair the user is comparing. */
const MAX_CHART_COMMANDS_PER_TURN = 2;

const INDICATOR_LABEL: Record<(typeof CHART_INDICATORS)[number], string> = {
  VOL: 'Volume', MA: 'Moving average', EMA: 'EMA', BOLL: 'Bollinger Bands', RSI: 'RSI', MACD: 'MACD',
};
const PARAM_HINT = 'MA/EMA/RSI: [length]; BOLL: [length, std dev]; MACD: [fast, slow, signal]; VOL: [average length]. Omit for the defaults (MA 20, EMA 50, BOLL 20/2, RSI 14, MACD 12/26/9).';

const symbol = z.string().min(2).max(30).describe('Symbol, base + quote with no separator: BTCUSDT (crypto), EURUSD or USDINR (spot forex)');
const exchange = z.enum(AI_EXCHANGES).optional().describe('BINANCE for crypto, FOREX for spot forex. Omit to infer from the symbol.');

const controlChartArgs = z.strictObject({
  symbol,
  exchange,
  timeframe: z.enum(CHART_TIMEFRAMES).optional().describe('Candle size to show. Required when marking levels or trendlines (they are computed on it); defaults to 1h then.'),
  chartType: z.enum(CHART_STYLES).optional().describe('Chart style; omit to keep the user\'s'),
  addIndicators: z
    .array(z.strictObject({ id: z.enum(CHART_INDICATORS), params: z.array(z.number()).max(3).optional().describe(PARAM_HINT) }))
    .max(6)
    .optional()
    .describe('Indicators to add (or re-configure)'),
  removeIndicators: z.array(z.enum(CHART_INDICATORS)).max(6).optional().describe('Indicators to remove'),
  onlyTheseIndicators: z.boolean().optional().describe('true: remove every indicator not in addIndicators'),
  mark: z
    .array(z.enum(['support_resistance', 'trendlines', 'fibonacci', 'previous_day', 'asian_session', 'bos', 'choch']))
    .max(7)
    .optional()
    .describe('Marks computed from the real candles: nearest support/resistance levels, the current rising-lows / falling-highs trendlines, and a Fibonacci retracement of the latest swing (its high and low are found for you). previous_day draws the previous trading day\'s high and low (PDH / PDL) from the daily candle: always use it for those, never levels. Forex and gold only: asian_session (latest Asian high and low), bos and choch (the latest one)'),
  position: z
    .strictObject({
      side: z.enum(['long', 'short']),
      entry: z.number().positive().optional().describe('Omit for the latest close'),
      stop: z.number().positive().optional().describe('Omit to have it placed just beyond the nearest support (long) or resistance (short), computed from the candles'),
      target: z.number().positive().optional().describe('Omit to have it placed at the nearest level in the trade\'s direction that pays at least the risk'),
      alerts: z.boolean().optional().describe('true to also set price alerts at the stop and at the target'),
    })
    .optional()
    .describe('Draw a trade plan with the chart\'s Long/Short position tool: a box from the entry to the target (reward) and to the stop (risk). Give only the side and the stop and target are derived from the real support and resistance, and the result says which level each comes from; give a price yourself only when it comes from this turn\'s analysis or the user. This only draws the plan (and sets alerts when asked); it places no order.'),
  draw: z
    .array(z.strictObject({
      tool: z.enum(DRAWING_KINDS.filter(k => k !== 'long' && k !== 'short') as [string, ...string[]]).describe('trend (line between two points), ray (from point 1 through point 2 onward), extended (line through both, both ways), arrow, hline, hray (horizontal from a point to the right), vline (a moment in time), fib (retracement from swing start to swing end), channel (trend line through points 1 and 2, width set by point 3), rect (zone between two corners), text, callout (point to label, then where the note sits), measure (price and time between two points)'),
      points: z.array(z.strictObject({
        time: z.string().max(40).optional().describe('ISO date-time (UTC) of a candle, from a tool result in this turn. Omit for the latest candle.'),
        price: z.number().positive(),
      })).min(1).max(3),
      text: z.string().min(1).max(60).optional().describe('For text and callout'),
      color: z.enum(['support', 'resistance', 'neutral', 'accent']).optional(),
    }))
    .max(8)
    .optional()
    .describe('Place any of the chart\'s drawing tools at exact points. Points per tool: hline, hray, vline, text 1; trend, ray, extended, arrow, fib, rect, callout, measure 2; channel 3. Use prices and candle times you read from a tool in this turn, never guessed ones. Prefer mark for support/resistance, trendlines and Fibonacci (computed for you).'),
  levels: z
    .array(z.strictObject({ price: z.number().positive(), kind: z.enum(['support', 'resistance', 'level']).default('level') }))
    .max(8)
    .optional()
    .describe('Extra horizontal lines at prices taken from tool results in this turn (never guessed). Not for keeping existing lines: erasing only removes what you name'),
  note: z.string().min(1).max(40).optional().describe('A short label placed at the latest candle'),
  clearDrawings: z
    .enum(['ai', 'all'])
    .optional()
    .describe("Erase drawings on this pair first: 'ai' = everything you (TradingGurukul AI) drew, for \"remove what you drew\" / \"clear your lines\"; 'all' = every drawing including the user's own, only when they ask to clear the whole chart"),
  removeMarks: z
    .array(z.enum(['support_resistance', 'trendlines', 'levels', 'notes', 'range', 'fibonacci', 'position', 'drawings']))
    .max(8)
    .optional()
    .describe("Erase only these kinds of your marks, e.g. ['trendlines'] for \"remove the trendline\", ['range'] for the active-tracking range, ['position'] for a trade plan box, ['drawings'] for what you placed with draw; implies clearDrawings 'ai'"),
  openChart: z
    .boolean()
    .optional()
    .describe('true to also take the user to the full Chart page: when they ask to open, go to or switch to the chart. Omit to show the chart inside the chat (with an Open chart button), e.g. for an analysis or "show me".'),
});

const MARK_OF: Record<'support_resistance' | 'trendlines' | 'levels' | 'notes' | 'range' | 'fibonacci' | 'position' | 'drawings', MarkTag> = {
  support_resistance: 'support_resistance', trendlines: 'trendline', levels: 'level', notes: 'note', range: 'range', fibonacci: 'fib', position: 'position', drawings: 'drawing',
};
const MARK_LABEL: Record<MarkTag, string> = {
  support_resistance: 'support/resistance lines', trendline: 'trendlines', level: 'price lines', note: 'notes', range: 'tracking range',
  fib: 'Fibonacci retracement', position: 'trade plan', drawing: 'drawings',
};
const TOOL_LABEL: Record<string, string> = {
  trend: 'Trend line', ray: 'Ray', extended: 'Extended line', arrow: 'Arrow', hline: 'Horizontal line', hray: 'Horizontal ray', vline: 'Vertical line',
  fib: 'Fibonacci retracement', channel: 'Parallel channel', rect: 'Rectangle', text: 'Text', callout: 'Callout', measure: 'Measure',
};

/**
 * When the day's high and low were made: the candle on the user's own timeframe when those candles
 * cover the day, else the hour. Null when neither does.
 */
async function madeOn(date: string, own: AnnotationCandle[], timeframe: string, hours: () => Promise<AnnotationCandle[]>) {
  const start = Date.parse(`${date}T00:00:00Z`), end = start + 86_400_000;
  const within = (list: AnnotationCandle[]) => ((list[0]?.openTime ?? Infinity) <= start ? extremes(list.filter(c => c.openTime >= start && c.openTime < end)) : null);
  return (timeframe === '1w' ? null : within(own)) ?? within(await hours());
}

export function createAppControlTools(market: MarketGateway): AssistantTool[] {
  let chartCommands = 0;
  let rangesSet = 0;
  const hourly = async (pair: string, ex: string) => (await market.candles(pair, '1h', MARK_CANDLES, ex).catch(() => ({ candles: [] }))).candles;

  return [
    defineTool(
      'control_chart',
      'Change the user\'s chart in the app: open a pair and timeframe, add, re-configure or remove indicators (Volume, MA, EMA, Bollinger Bands, RSI, MACD), switch the chart style, mark it with support/resistance levels and trendlines computed from real candles or with specific prices, and erase drawings (clearDrawings / removeMarks). The app applies everything to the user\'s chart immediately (they can undo) and shows the result as a live chart inside the chat with an Open chart button; set openChart to also take them to the Chart page. Use it whenever the user asks to open, show, mark, draw, remove, erase or clear something on a chart, or add/remove an indicator, and when marking levels or a trendline makes your explanation clearer. Returns exactly what was applied, with the computed prices, so you can explain it.',
      controlChartArgs,
      async args => {
        if (chartCommands >= MAX_CHART_COMMANDS_PER_TURN) throw new ToolInputError(`At most ${MAX_CHART_COMMANDS_PER_TURN} chart changes per answer; combine the changes into one call.`);
        const pair = normalizeSymbol(args.symbol);
        const ex = resolveExchange(pair, args.exchange);
        const wantsMarks = !!(args.mark?.length || args.note || args.position || args.draw?.length);
        if (args.position?.entry !== undefined && args.position.stop !== undefined && args.position.target !== undefined) {
          const issue = positionPlanIssue({ side: args.position.side, entry: args.position.entry, stop: args.position.stop, target: args.position.target });
          if (issue) throw new ToolInputError(issue);
        }
        for (const d of args.draw ?? []) {
          const need = DRAWING_POINTS[d.tool as keyof typeof DRAWING_POINTS];
          if (d.points.length !== need) throw new ToolInputError(`${d.tool} takes ${need} point${need === 1 ? '' : 's'}, not ${d.points.length}.`);
          if ((d.tool === 'text' || d.tool === 'callout') && !d.text) throw new ToolInputError(`${d.tool} needs text.`);
          for (const p of d.points) if (p.time !== undefined && !Number.isFinite(Date.parse(p.time))) throw new ToolInputError(`"${p.time}" is not an ISO date-time.`);
        }
        const timeframe = args.timeframe ?? (wantsMarks ? '1h' : undefined);

        const summary: string[] = [];
        const drawings: ChartDrawingSpec[] = [];
        let planAlerts: { symbol: string; condition: 'above' | 'below'; price: number }[] = [];
        const result: Record<string, unknown> = {
          appliedToUserChart: true,
          shownAs: args.openChart ? 'the Chart page (opened for the user)' : 'a live chart in the chat, with an Open chart button',
          exchange: ex,
          symbol: pair,
          timeframe: timeframe ?? 'unchanged (the user\'s current one)',
        };

        // Marks are computed from candles; this also proves the pair exists before the app switches to it.
        if (wantsMarks || args.levels?.length) {
          const history = await market.candles(pair, timeframe ?? '1h', MARK_CANDLES, ex).catch(error => {
            throw new ToolInputError(`No candles for ${pair} on ${ex}: ${error instanceof Error ? error.message : 'unavailable'}. Check the symbol with search_symbols.`);
          });
          const candles = history.candles;
          const closed = candles.filter(c => c.isClosed);
          if (closed.length < 10) throw new ToolInputError(`Not enough candle data for ${pair} on ${timeframe ?? '1h'}.`);
          const last = closed.at(-1)!;
          /** The candle still forming, where a line "to now" ends. */
          const live = candles.at(-1)!.openTime;
          result.lastClose = Number(last.close);
          result.lastCandleTime = new Date(last.openTime).toISOString();

          if (args.mark?.includes('support_resistance')) {
            const levels = supportResistance(candles);
            // The house method (domain/house-lessons): zones on forex and gold, lines elsewhere.
            drawings.push(...(ex === 'FOREX' ? zoneDrawings(levels, live) : levelDrawings(levels, last.openTime)));
            result.levels = levels.map(({ zone, ...l }) => (ex === 'FOREX' ? { ...l, zone: { low: zone.low, high: zone.high } } : l));
            for (const l of levels) summary.push(`${l.kind === 'support' ? 'Support' : 'Resistance'} ${l.price}${l.touches > 1 ? ` (${l.touches} touches)` : ''}`);
          }
          if (args.mark?.includes('trendlines')) {
            const lines = trendlines(candles);
            drawings.push(...trendlineDrawings(lines));
            result.trendlines = lines.map(l => ({
              direction: l.direction,
              status: l.status,
              from: { time: new Date(l.from.time).toISOString(), price: l.from.price },
              to: { time: new Date(l.to.time).toISOString(), price: l.to.price },
              slopePerCandle: l.slopePerCandle,
              valueAtLatestCandle: trendlineAt(l, closed),
            }));
            if (!lines.length) result.trendlinesNote = 'No clean trendline: the recent swings do not rise or fall consistently.';
            for (const l of lines) summary.push(`${l.direction === 'up' ? 'Uptrend' : 'Downtrend'} line${l.status === 'broken' ? ' (broken)' : ''} from ${l.from.price} to ${l.to.price}`);
          }
          if (args.mark?.includes('previous_day')) {
            const daily = await market.candles(pair, '1d', 5, ex).catch(() => null);
            const day = daily && previousDay(daily.candles, Date.now(), ex);
            if (!day) throw new ToolInputError(`The previous day's high and low for ${pair} are unavailable right now. Tell the user; do not work them out from other numbers.`);
            const made = ex === 'FOREX' ? await madeOn(day.date, candles, timeframe ?? '1h', () => hourly(pair, ex)) : null;
            for (const [text, letter, price, time, color] of [['PDH', 'H', day.high, made?.high.time, 'resistance'], ['PDL', 'L', day.low, made?.low.time, 'support']] as const) {
              if (time !== undefined) drawings.push(...flatLine({ time, price }, live, `${letter} ${price}`, color, 'level'));
              else drawings.push({ kind: 'hline', points: [{ time: last.openTime, price }], color, text, tag: 'level' });
              summary.push(`${text} ${price}`);
            }
            result.previousDay = day;
          }
          if (args.mark?.includes('asian_session')) {
            if (ex !== 'FOREX') throw new ToolInputError('asian_session is for forex and gold only.');
            const days = sessionDays(await hourly(pair, ex));
            const day = days.at(-1);
            if (!day) throw new ToolInputError(`The Asian session's high and low for ${pair} are unavailable right now. Tell the user; do not work them out from other numbers.`);
            drawings.push(...flatLine(day.asian.high, live, `Asian H ${day.asian.high.price}`, 'resistance', 'level'), ...flatLine(day.asian.low, live, `Asian L ${day.asian.low.price}`, 'support', 'level'));
            summary.push(`Asian high ${day.asian.high.price}`, `Asian low ${day.asian.low.price}`);
            result.asianSession = sessionFacts([day])[0];
          }
          const wanted = (['bos', 'choch'] as const).filter(m => args.mark?.includes(m));
          if (wanted.length) {
            if (ex !== 'FOREX') throw new ToolInputError('bos and choch are for forex and gold only.');
            const structure = marketStructure(candles);
            result.structure = structureFacts(structure);
            for (const m of wanted) {
              const found = structure?.[m], name = m === 'bos' ? 'BOS' : 'CHoCH';
              if (!found) { result[`${m}Note`] = `No clear ${name} in these candles: none was drawn.`; continue; }
              drawings.push(...breakDrawing(name, found));
              summary.push(`${name} ${found.level.price} (${found.direction})`);
            }
          }
          for (const l of args.levels ?? []) {
            drawings.push({ kind: 'hline', points: [{ time: last.openTime, price: l.price }], color: l.kind === 'level' ? 'accent' : l.kind, tag: 'level' });
            summary.push(`${l.kind === 'level' ? 'Level' : l.kind === 'support' ? 'Support' : 'Resistance'} ${l.price}`);
          }
          if (args.note) {
            drawings.push({ kind: 'text', points: [{ time: last.openTime, price: Number(last.high) }], color: 'accent', text: args.note, tag: 'note' });
            summary.push(`Note “${args.note}”`);
          }
          if (args.mark?.includes('fibonacci')) {
            const swing = fibSwing(candles);
            if (swing) {
              drawings.push(fibDrawing(swing));
              result.fibonacci = {
                swing: swing.direction === 'up' ? 'low to high' : 'high to low',
                from: { time: new Date(swing.from.time).toISOString(), price: swing.from.price },
                to: { time: new Date(swing.to.time).toISOString(), price: swing.to.price },
                retracements: swing.levels,
              };
              summary.push(`Fibonacci retracement ${swing.from.price} → ${swing.to.price}`);
            } else result.fibonacciNote = 'No clear swing to measure: the recent candles are too flat.';
          }
          if (args.position) {
            const { side, alerts, ...given } = args.position;
            const plan = derivePlan(side, candles, given);
            if (!plan) throw new ToolInputError(`No ${side} plan fits here: with these prices the stop and target would not be on the right sides of the entry. Give entry, stop and target yourself.`);
            const box = positionDrawing(plan, candles)!;
            drawings.push(box);
            const ratio = rewardToRisk(plan);
            result.position = {
              side: plan.side, entry: plan.entry, stop: plan.stop, target: plan.target, rewardToRisk: ratio, basis: plan.basis,
              alerts: alerts ? 'Price alerts were set at the stop and at the target.' : 'No price alerts were set (pass alerts: true, or use control_terminal).',
              note: 'Drawn as a plan only. No order was placed.',
            };
            summary.push(`${side === 'long' ? 'Long' : 'Short'} plan: entry ${plan.entry}, stop ${plan.stop}, target ${plan.target} (${ratio} : 1)`);
            if (alerts) {
              // A long is stopped below and paid above; a short the other way round.
              planAlerts = [
                { symbol: pair, condition: side === 'long' ? 'below' : 'above', price: plan.stop },
                { symbol: pair, condition: side === 'long' ? 'above' : 'below', price: plan.target },
              ];
            }
          }
          for (const d of args.draw ?? []) {
            const kind = d.tool as keyof typeof DRAWING_POINTS;
            // Times are snapped into the candles that were read; a missing time is the latest candle.
            const points = d.points.map(p => ({ time: p.time === undefined ? last.openTime : Date.parse(p.time), price: p.price }));
            drawings.push({ kind, points, color: d.color ?? 'accent', ...(d.text && { text: d.text }), tag: 'drawing' });
            summary.push(`${TOOL_LABEL[kind] ?? kind}${d.text ? ` “${d.text}”` : ''} at ${d.points.map(p => p.price).join(' → ')}`);
          }
        }

        // Erasing happens in the app (only it knows what is on the chart); it runs before any new marks.
        const marks = [...new Set((args.removeMarks ?? []).map(m => MARK_OF[m]))];
        const scope = args.clearDrawings ?? (marks.length ? 'ai' : undefined);
        const removeDrawings = scope ? { scope, ...(scope === 'ai' && marks.length && { marks }) } : undefined;
        if (removeDrawings) {
          const erased = removeDrawings.scope === 'all'
            ? 'Erased every drawing on the chart'
            : marks.length ? `Erased your ${marks.map(m => MARK_LABEL[m]).join(' and ')}` : 'Erased the drawings TradingGurukul AI made';
          summary.unshift(erased);
          result.erased = { ...removeDrawings, note: "The app removes them from the user's chart (they can undo)." };
        }

        const add = (args.addIndicators ?? []).map(i => ({ id: i.id, ...(i.params?.length && { params: i.params }) }));
        // Indicators first, in the order asked for, then the marks.
        summary.unshift(...add.map(i => `${INDICATOR_LABEL[i.id]}${i.params ? ` (${i.params.join(', ')})` : ''}`));
        for (const id of args.removeIndicators ?? []) summary.push(`Removed ${INDICATOR_LABEL[id]}`);
        if (args.chartType) summary.push(`${args.chartType[0]!.toUpperCase()}${args.chartType.slice(1)} chart`);
        if (!summary.length) summary.push(`Opened ${pair}${timeframe ? ` ${timeframe}` : ''}`);

        const indicators = add.length || args.removeIndicators?.length || args.onlyTheseIndicators
          ? { ...(add.length && { add }), ...(args.removeIndicators?.length && { remove: args.removeIndicators }), ...(args.onlyTheseIndicators && { only: true }) }
          : undefined;
        result.indicators = indicators ?? 'unchanged';
        result.note = args.openChart
          ? 'The app opened the Chart page with these changes. Explain what they show; do not list every number twice.'
          : 'The user sees this chart in the chat and the changes are saved to their Chart page. Explain what it shows; do not list every number twice.';
        chartCommands++;

        const block: ChartCommandBlock = {
          type: 'chart_command',
          data: {
            exchange: ex,
            symbol: pair,
            ...(timeframe && { timeframe }),
            ...(args.chartType && { chartType: args.chartType }),
            ...(indicators && { indicators }),
            ...(removeDrawings && { removeDrawings }),
            ...(drawings.length && { drawings }),
            ...(args.openChart && { open: true }),
            summary,
          },
        };
        const alertBlock: TerminalCommandBlock | null = planAlerts.length
          ? { type: 'terminal_command', data: { alerts: { add: planAlerts }, summary: planAlerts.map(a => `Alert: ${a.symbol} ${a.condition} ${a.price}`) } }
          : null;
        return { result, blocks: alertBlock ? [block, alertBlock] : [block] };
      },
    ),
    defineTool(
      'track_range',
      'Active tracking: set (or re-set) the price range the app watches on the user\'s chart. Computes the nearest tested support and resistance around the latest close from real candles, erases your previous tracking range, draws the new one on their chart (a band with both edges), and tells the app to watch it: when price leaves the range the app messages you again so you can re-mark it. Call it when a message starts with "Active tracking:", or when the user asks you to track, watch or monitor a pair or its range. Returns the range and where price sits in it, so you can say what to do next.',
      z.strictObject({
        symbol,
        exchange,
        timeframe: z.enum(CHART_TIMEFRAMES).optional().describe('Candle size the range is computed on: the chart\'s timeframe. Defaults to 1h.'),
      }),
      async args => {
        if (rangesSet >= 1) throw new ToolInputError('The tracking range is already set for this answer; explain it instead of calling track_range again.');
        const pair = normalizeSymbol(args.symbol);
        const ex = resolveExchange(pair, args.exchange);
        const timeframe = args.timeframe ?? '1h';
        const history = await market.candles(pair, timeframe, MARK_CANDLES, ex).catch(error => {
          throw new ToolInputError(`No candles for ${pair} on ${ex}: ${error instanceof Error ? error.message : 'unavailable'}. Check the symbol with search_symbols.`);
        });
        const range = trackingRange(history.candles);
        if (!range) throw new ToolInputError(`Not enough candle data for ${pair} on ${timeframe} to set a range.`);
        rangesSet++;

        const edge = (touches: number) => (touches > 1 ? `tested ${touches} times` : 'a recent extreme, not yet tested');
        const block: ChartCommandBlock = {
          type: 'chart_command',
          data: {
            exchange: ex,
            symbol: pair,
            timeframe,
            removeDrawings: { scope: 'ai', marks: ['range'] },
            drawings: rangeDrawings(range, history.candles),
            summary: [`Tracking range ${range.low} – ${range.high}`],
            tracking: { low: range.low, high: range.high, lastClose: range.lastClose },
          },
        };
        return {
          result: {
            tracking: true,
            exchange: ex,
            symbol: pair,
            timeframe,
            lastClose: range.lastClose,
            range: { low: range.low, high: range.high, widthPercent: range.widthPercent },
            support: { price: range.low, strength: edge(range.lowTouches) },
            resistance: { price: range.high, strength: edge(range.highTouches) },
            positionInRangePercent: range.positionPercent,
            note: 'The range is drawn on the user\'s chart and the app is watching it; it will message you when price leaves it. Tell the user, in two or three short sentences, where price sits in the range and what to do or watch for at each edge. Do not repeat every number.',
          },
          blocks: [block],
        };
      },
    ),
    defineTool(
      'replay_backtest',
      'Replay a saved backtest on the Backtest page: the app opens the run and plays its historical candles one by one, showing the date and time, each entry and exit as it happened and the equity at that moment. Use it when the user asks to replay, play back, watch or step through a backtest, or to see what happened at a date or at a trade. Give `at` to start from a date and time, or `trade` to start where that trade opens; neither starts from the beginning. The user can pause, step and change speed themselves.',
      z.strictObject({
        backtestId: z.uuid().describe('The saved backtest to replay: the one on screen, or an id returned by a tool in this conversation'),
        at: z.string().max(40).optional().describe('Where to start: an ISO date-time in UTC inside the tested period, e.g. 2026-03-14T09:00:00Z (a date alone means 00:00 UTC)'),
        trade: z.number().int().min(1).max(200_000).optional().describe('Start where this trade opens: 1 is the first trade of the run. Takes precedence over at.'),
        play: z.boolean().optional().describe('false to stop on that moment instead of playing from it. Default true.'),
        speed: z.number().min(1).max(50).optional().describe('Candles per second: 1, 2, 5, 10, 25 or 50. Omit to keep the user\'s speed.'),
      }),
      async ({ backtestId, at, trade, play, speed }) => {
        let moment: string | undefined;
        if (at !== undefined) {
          const ms = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(at.trim()) ? `${at.trim()}T00:00:00Z` : at.trim());
          if (!Number.isFinite(ms)) throw new ToolInputError('at must be an ISO date-time in UTC, e.g. 2026-03-14T09:00:00Z.');
          moment = new Date(ms).toISOString();
        }
        const playing = play ?? true;
        return {
          result: {
            replaying: true,
            from: trade !== undefined ? `where trade ${trade} opens` : moment ?? 'the start of the run',
            state: playing ? 'playing' : 'paused there',
            note: 'The app has opened the backtest and its replay for the user. A moment outside the tested period is moved to the nearest candle of the run.',
          },
          blocks: [{ type: 'navigate', data: { page: 'backtest', backtestId, replay: { ...(moment && { at: moment }), ...(trade !== undefined && { trade }), play: playing, ...(speed !== undefined && { speed }) } } }],
        };
      },
      { terminal: true },
    ),
    defineTool(
      'open_page',
      'Take the user to a page of the app: home (this AI chat), market (forex and crypto price lists), chart (the trading terminal; pass symbol to open that pair), backtest (strategy builder, historical backtests and their full analysis; pass backtestId to show one run), portfolio (paper positions, orders and trade journal), news, calendar (economic events) or community. Use when the user asks to go somewhere or to see something that lives on a page. To show a chart with indicators or marks, use control_chart instead.',
      z.strictObject({
        page: z.enum(APP_PAGES),
        symbol: symbol.optional(),
        exchange,
        timeframe: z.enum(CHART_TIMEFRAMES).optional(),
        backtestId: z.uuid().optional().describe('page backtest only: a saved backtest id returned by a tool in this conversation, to open its analysis'),
      }),
      async ({ page, symbol: raw, exchange: ex, timeframe, backtestId }) => {
        const pair = raw ? normalizeSymbol(raw) : undefined;
        const resolved = pair ? resolveExchange(pair, ex) : undefined;
        return {
          result: { opened: page, ...(pair && { symbol: pair, exchange: resolved }), note: 'The app has opened the page for the user.' },
          blocks: [{ type: 'navigate', data: { page, ...(pair && { symbol: pair, exchange: resolved }), ...(timeframe && { timeframe }), ...(page === 'backtest' && backtestId && { backtestId }) } }],
        };
      },
      { terminal: true },
    ),
  ];
}
