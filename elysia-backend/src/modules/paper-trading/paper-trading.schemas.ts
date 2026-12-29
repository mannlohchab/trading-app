// Strict request schemas. User ids never come from requests.
import { z } from 'zod';
import { dec } from '../backtesting';
import { TIMEFRAMES } from '../market/domain/market-options';
import { PAPER_EXCHANGES } from './instruments/contract-specs';
import { MARGIN } from './paper-trading.constants';
import { MAX_LIVE_DURATION_MINUTES } from './strategies/strategy-deadline';

export const liveScheduleFields = {
  endTime: z.union([z.number().int().nonnegative().max(8_640_000_000_000_000), z.string().datetime({ offset: true }).transform(v => Date.parse(v))]).optional(),
  durationMinutes: z.number().int().min(1).max(MAX_LIVE_DURATION_MINUTES).optional(),
  closePositionAtEnd: z.boolean().optional(),
};

const decimal = (label: string) =>
  z.union([z.string(), z.number()])
    .transform(v => String(v).trim())
    .refine(v => /^\d+(\.\d{1,12})?$/.test(v) && dec.cmp(v, '0') > 0, `${label} must be a positive decimal number.`)
    .refine(v => v.length <= 28, `${label} is too large.`);

/** Prices stay below what amounts can hold in the database once multiplied by the largest quantity. */
const price = (label: string) => decimal(label).refine(v => dec.cmp(v, '1000000000') <= 0, `${label} is too large.`);

const page = { limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).max(1_000_000).default(0) };

const leverage = (max: number) => z.number().int().min(1).max(max).optional();
const accountSettings = { accountType: z.enum(['STANDARD', 'RAW']).optional(), forexLeverage: leverage(MARGIN.maxForexLeverage), cryptoLeverage: leverage(MARGIN.maxCryptoLeverage) };

const percent = (min: number, max: number) => z.number().min(min).max(max);
const challengeRules = z.strictObject({ profitTargetPct: percent(1, 100), maxDailyLossPct: percent(0.5, 50), maxTotalLossPct: percent(1, 50), dailyLimitAction: z.enum(['FAIL', 'PAUSE']).optional() })
  .refine(c => c.maxDailyLossPct <= c.maxTotalLossPct, { message: 'The daily loss limit cannot exceed the maximum loss.', path: ['maxDailyLossPct'] });

export const createAccountSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  initialBalance: decimal('initialBalance').optional(),
  /** Makes it a prop firm challenge; a demo account without. Fixed once created. */
  challenge: challengeRules.optional(),
  ...accountSettings,
});

export const updateAccountSchema = z.strictObject({
  name: z.string().trim().min(1).max(100).optional(),
  status: z.enum(['ACTIVE', 'PAUSED', 'CLOSED']).optional(),
  ...accountSettings,
}).refine(v => Object.keys(v).length > 0, 'Provide at least one change.');

const clientOrderId = z.string().min(1).max(100).regex(/^[A-Za-z0-9_.:-]+$/);
const expiresAt = z.string().datetime({ offset: true });
const protectionFields = {
  stopLoss: price('stopLoss'), takeProfit: price('takeProfit'), trailingDistance: price('trailingDistance'),
};

export const positionProtectionSchema = z.strictObject({
  stopLoss: protectionFields.stopLoss.nullable(),
  takeProfit: protectionFields.takeProfit.nullable(),
  trailingDistance: protectionFields.trailingDistance.nullable(),
});

export const editOrderSchema = z.strictObject({
  quantity: decimal('quantity').optional(), price: price('price').optional(), stopPrice: price('stopPrice').optional(),
  stopLoss: protectionFields.stopLoss.nullable().optional(), takeProfit: protectionFields.takeProfit.nullable().optional(),
  trailingDistance: protectionFields.trailingDistance.nullable().optional(), expiresAt: expiresAt.nullable().optional(),
}).refine(v => Object.keys(v).length > 0, 'Provide at least one change.');

export const closePositionSchema = z.strictObject({
  quantity: decimal('quantity').optional(), clientOrderId: clientOrderId.optional(),
});

export const placeOrderSchema = z.strictObject({
  accountId: z.uuid(),
  /** Where the symbol trades; BINANCE (crypto) when left out. */
  exchange: z.enum(PAPER_EXCHANGES).default('BINANCE'),
  symbol: z.string().min(2).max(30),
  side: z.enum(['BUY', 'SELL']),
  type: z.enum(['MARKET', 'LIMIT', 'STOP_MARKET', 'STOP_LIMIT']),
  quantity: decimal('quantity'),
  price: price('price').optional(),
  stopPrice: price('stopPrice').optional(),
  timeInForce: z.enum(['GTC', 'IOC', 'FOK', 'DAY', 'GTD']).default('GTC'),
  expiresAt: expiresAt.optional(),
  stopLoss: protectionFields.stopLoss.optional(), takeProfit: protectionFields.takeProfit.optional(), trailingDistance: protectionFields.trailingDistance.optional(),
  reduceOnly: z.boolean().default(false),
  /** Repeat a request with the same key to get the same order back instead of a duplicate. */
  clientOrderId: clientOrderId.optional(),
}).superRefine((o, ctx) => {
  const limit = o.type === 'LIMIT' || o.type === 'STOP_LIMIT';
  const stop = o.type === 'STOP_MARKET' || o.type === 'STOP_LIMIT';
  if (limit && !o.price) ctx.addIssue({ code: 'custom', path: ['price'], message: 'Limit orders need a price.' });
  if (!limit && o.price) ctx.addIssue({ code: 'custom', path: ['price'], message: 'Only limit orders take a price.' });
  if (stop && !o.stopPrice) ctx.addIssue({ code: 'custom', path: ['stopPrice'], message: 'Stop orders need a stopPrice.' });
  if (!stop && o.stopPrice) ctx.addIssue({ code: 'custom', path: ['stopPrice'], message: 'Only stop orders take a stopPrice.' });
  if (stop && (o.timeInForce === 'IOC' || o.timeInForce === 'FOK')) ctx.addIssue({ code: 'custom', path: ['timeInForce'], message: 'Only MARKET and LIMIT orders take IOC/FOK.' });
  if ((o.timeInForce === 'GTD') !== !!o.expiresAt) ctx.addIssue({ code: 'custom', path: ['expiresAt'], message: o.timeInForce === 'GTD' ? 'GTD orders need an expiry time.' : 'Only GTD orders take an expiry time.' });
});
export type PlaceOrderRequest = z.infer<typeof placeOrderSchema>;

export const listOrdersQuery = z.object({
  ...page,
  accountId: z.uuid().optional(),
  status: z.enum(['PENDING', 'OPEN', 'PARTIALLY_FILLED', 'FILLED', 'CANCELLED', 'REJECTED', 'EXPIRED']).optional(),
  symbol: z.string().max(30).optional(),
});
export const instrumentQuery = z.object({ accountId: z.uuid(), exchange: z.enum(PAPER_EXCHANGES).default('BINANCE') });
export const listPositionsQuery = z.object({ ...page, accountId: z.uuid().optional(), status: z.enum(['OPEN', 'CLOSED']).optional() });
export const pageQuery = z.object(page);

const timestamp = z.coerce.number().int().min(0).max(8_640_000_000_000_000);
const isTimezone = (zone: string) => {
  try {
    return !!new Intl.DateTimeFormat('en-US', { timeZone: zone });
  } catch {
    return false;
  }
};
/** Past trades and their figures. from and to are inclusive Unix milliseconds on the closing time. */
export const tradeAnalyticsQuery = z.object({
  ...page,
  symbols: z.string().max(2000).transform(v => v.split(',').map(s => s.trim().toUpperCase()).filter(Boolean)).optional(),
  side: z.enum(['LONG', 'SHORT']).optional(),
  outcome: z.enum(['win', 'loss']).optional(),
  from: timestamp.optional(),
  to: timestamp.optional(),
  timezone: z.string().max(60).refine(isTimezone, 'Unknown timezone.').optional(),
});
export type TradeAnalyticsQuery = z.infer<typeof tradeAnalyticsQuery>;

export const listStrategiesQuery = z.object({ ...page, status: z.enum(['CREATED', 'RUNNING', 'PAUSED', 'STOPPED', 'FAILED']).optional() });

export const startStrategySchema = z.strictObject({
  ...liveScheduleFields,
  accountId: z.uuid(),
  strategyVersionId: z.uuid().optional(),
  symbol: z.string().min(2).max(30).optional(),
  timeframe: z.enum(TIMEFRAMES).optional(),
  positionSizing: z.strictObject({ type: z.literal('percent_of_equity'), value: decimal('positionSizing.value').refine(v => Number(v) <= 100, 'At most 100.') }).optional(),
  execution: z.strictObject({
    commissionPercent: z.union([z.string(), z.number()]).transform(v => String(v)).refine(v => /^\d+(\.\d{1,12})?$/.test(v) && Number(v) <= 5, 'commissionPercent must be 0–5.').optional(),
    slippageBps: z.number().int().min(0).max(1000).optional(),
  }).optional(),
}).refine(v => v.endTime === undefined || v.durationMinutes === undefined, 'Choose endTime or durationMinutes, not both.')
  .refine(v => !v.closePositionAtEnd || v.endTime !== undefined || v.durationMinutes !== undefined, 'closePositionAtEnd requires a deadline.');
export type StartStrategyRequest = z.infer<typeof startStrategySchema>;

export const stopStrategySchema = z.strictObject({ closePosition: z.boolean().default(false) });
