// Replay session rules, as plain zod schemas. zod is used as a pure schema library (as in the
// strategies module): the same schema validates the request and documents the shape. No Elysia,
// no Drizzle — the HTTP layer only parses, the repository only stores what passed here.
import { z } from 'zod';
import { ReplayError } from './errors';

export type ReplayMode = 'practice' | 'prop';
export type ReplayStatus = 'ACTIVE' | 'PASSED' | 'FAILED' | 'ARCHIVED';
export type ReplayTradeSide = 'LONG' | 'SHORT';

/** Where a session is in its life: set up but not started, being traded, or finished (read-only). */
export type ReplayPhase = 'ready' | 'running' | 'finished';
export function phaseOf(s: { startedAt: Date | null; finishedAt: Date | null }): ReplayPhase {
  return s.finishedAt ? 'finished' : s.startedAt ? 'running' : 'ready';
}

export type ReplayCosts ={ spread?: number; commissionPerLot?: number; commissionPct?: number };
export type ReplayRisk = { defaultRiskPct?: number; autoBreakevenR?: number };
export type ReplayPropRules = { profitTargetPct: number; maxDailyLossPct: number; maxTotalLossPct: number };

/** Opaque client replay state, capped by JSON bytes (512 KB). */
export const MAX_STATE_BYTES = 512 * 1024;
export const MAX_TRADES_PER_CALL = 200;
export const MAX_TRADE_NOTES = 5_000;
export const MAX_SESSION_SYMBOLS = 6;
export const MAX_DESCRIPTION = 2_000;
/** The most active time one heartbeat may report. */
export const MAX_ACTIVITY_MS = 120_000;

const costsSchema = z.strictObject({
  spread: z.number().finite().min(0).optional(),
  commissionPerLot: z.number().finite().min(0).optional(),
  commissionPct: z.number().finite().min(0).optional(),
});

const riskSchema = z.strictObject({
  defaultRiskPct: z.number().finite().min(0).max(100).optional(),
  autoBreakevenR: z.number().finite().min(0).optional(),
});

const propRulesSchema = z.strictObject({
  profitTargetPct: z.number().finite().positive(),
  maxDailyLossPct: z.number().finite().positive(),
  maxTotalLossPct: z.number().finite().positive(),
});

const symbolsSchema = z
  .array(z.string().min(1).max(40))
  .min(1, `Choose 1 to ${MAX_SESSION_SYMBOLS} symbols.`)
  .max(MAX_SESSION_SYMBOLS, `Choose 1 to ${MAX_SESSION_SYMBOLS} symbols.`)
  .refine(keys => new Set(keys).size === keys.length, 'Symbols must be unique.');

export const createReplaySessionSchema = z
  .strictObject({
    name: z.string().trim().min(1, 'Name is required.').max(100, 'Name must be at most 100 characters.'),
    mode: z.enum(['practice', 'prop']).default('practice'),
    currency: z.string().regex(/^[A-Z]{3,10}$/, 'Use an uppercase currency code such as USD.').default('USD'),
    starting_balance: z.number().finite().positive('Starting balance must be greater than zero.'),
    /** Inclusive replay range, Unix milliseconds. */
    range_start: z.number().int(),
    range_end: z.number().int(),
    symbols: symbolsSchema,
    costs: costsSchema.default({}),
    risk: riskSchema.default({}),
    prop_rules: propRulesSchema.nullish(),
  })
  .refine(s => s.range_start < s.range_end, { message: 'range_start must be before range_end.', path: ['range_start'] })
  .refine(s => s.mode !== 'prop' || s.prop_rules != null, {
    message: 'Prop sessions need prop_rules.',
    path: ['prop_rules'],
  });

/** name, status (ARCHIVED only), costs and risk — nothing else on an existing session. */
export const patchReplaySessionSchema = z
  .strictObject({
    name: z.string().trim().min(1, 'Name is required.').max(100, 'Name must be at most 100 characters.'),
    description: z.string().trim().max(MAX_DESCRIPTION, `Description must be at most ${MAX_DESCRIPTION} characters.`).nullable(),
    status: z.literal('ARCHIVED'),
    costs: costsSchema,
    risk: riskSchema,
  })
  .partial()
  .refine(s => Object.keys(s).length > 0, 'Provide at least one field to update.');

export const putReplayStateSchema = z.strictObject({
  clock_time: z.number().int(),
  state: z.record(z.string(), z.unknown()),
});

/** Target clock for a rewind, Unix milliseconds; the range checks happen against the stored session. */
export const rewindReplaySchema = z.strictObject({
  to: z.number().int(),
});

const tradeSchema = z
  .strictObject({
    seq: z.number().int().min(0),
    symbol_key: z.string().min(1).max(40),
    side: z.enum(['LONG', 'SHORT']),
    qty: z.number().finite().positive(),
    entry_price: z.number().finite().positive(),
    exit_price: z.number().finite().min(0),
    entry_time: z.number().int(),
    exit_time: z.number().int(),
    gross: z.number().finite(),
    charges: z.number().finite(),
    net: z.number().finite(),
    initial_risk: z.number().finite().positive().nullish(),
    r_multiple: z.number().finite().nullish(),
    mae: z.number().finite().nullish(),
    mfe: z.number().finite().nullish(),
    exit_reason: z.string().max(100).nullish(),
    entry_type: z.enum(['market', 'limit', 'stop', 'stop_limit']).nullish(),
    legs: z.array(z.unknown()).default([]),
    notes: z.string().max(MAX_TRADE_NOTES, `Notes must be at most ${MAX_TRADE_NOTES} characters.`).nullish(),
    tags: z.array(z.string().min(1).max(40)).max(20).default([]),
    playbook_id: z.string().max(60).nullish(),
    checklist: z.record(z.string(), z.unknown()).nullish(),
  })
  .refine(t => t.exit_time >= t.entry_time, {
    message: 'exit_time must not be before entry_time.',
    path: ['exit_time'],
  });

export const addReplayTradesSchema = z.strictObject({
  trades: z
    .array(tradeSchema)
    .min(1, 'Provide at least one trade.')
    .max(MAX_TRADES_PER_CALL, `At most ${MAX_TRADES_PER_CALL} trades per request.`),
});

const orderSchema = z
  .strictObject({
    order_id: z.number().int().min(0).max(2_147_483_647),
    symbol_key: z.string().min(1).max(40),
    side: z.enum(['BUY', 'SELL']),
    order_type: z.enum(['market', 'limit', 'stop', 'stop_limit']),
    qty: z.number().finite().positive(),
    price: z.number().finite().positive().nullish(),
    placed_time: z.number().int(),
    cancelled_time: z.number().int(),
  })
  .refine(o => o.cancelled_time >= o.placed_time, { message: 'cancelled_time must not be before placed_time.', path: ['cancelled_time'] });

export const addReplayOrdersSchema = z.strictObject({
  orders: z
    .array(orderSchema)
    .min(1, 'Provide at least one order.')
    .max(MAX_TRADES_PER_CALL, `At most ${MAX_TRADES_PER_CALL} orders per request.`),
});

export const addReplayActivitySchema = z.strictObject({
  active_ms: z.number().int().min(1).max(MAX_ACTIVITY_MS),
});

export const bulkTagSchema = z
  .strictObject({
    ids: z.array(z.uuid()).min(1).max(MAX_TRADES_PER_CALL),
    add: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
    remove: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  })
  .refine(b => b.add.length + b.remove.length > 0, 'Choose a tag to add or remove.');

/** Journal fields of a stored trade; only these can change after the trade is saved. */
export const patchReplayTradeSchema = z
  .strictObject({
    notes: z.string().max(MAX_TRADE_NOTES, `Notes must be at most ${MAX_TRADE_NOTES} characters.`).nullable(),
    tags: z.array(z.string().trim().min(1).max(40)).max(20),
    playbook_id: z.uuid().nullable(),
    checklist: z.record(z.string(), z.boolean()).nullable(),
  })
  .partial()
  .refine(t => Object.keys(t).length > 0, 'Provide at least one field to update.');

const playbookFields = {
  name: z.string().trim().min(1, 'Name is required.').max(60, 'Name must be at most 60 characters.'),
  description: z.string().trim().max(1000, 'Description must be at most 1000 characters.').nullable(),
  checklist: z.array(z.string().trim().min(1).max(120)).max(30),
};
export const createReplayPlaybookSchema = z.strictObject({
  name: playbookFields.name,
  description: playbookFields.description.optional(),
  checklist: playbookFields.checklist.default([]),
});
export const patchReplayPlaybookSchema = z
  .strictObject(playbookFields)
  .partial()
  .refine(t => Object.keys(t).length > 0, 'Provide at least one field to update.');

/** Parses a request body, or throws ReplayError('VALIDATION_ERROR') with per-field messages. */
export function parseBody<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  const fields: Record<string, string> = {};
  for (const issue of parsed.error.issues) fields[issue.path.join('.') || '(body)'] ??= issue.message;
  throw new ReplayError('VALIDATION_ERROR', 'Some fields are invalid.', fields);
}

/** One validated trade as it arrives from the terminal (snake_case, as the API speaks). */
export type ReplayTradeInput = z.infer<typeof addReplayTradesSchema>['trades'][number];
