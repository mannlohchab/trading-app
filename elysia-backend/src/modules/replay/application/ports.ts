// What the application layer needs from the database, as plain types and interfaces. The
// implementation lives in infrastructure/ (Drizzle); this file imports nothing from it.
import type { ActivityDay, EntryType, HistoryOrder, HistorySession, HistoryTrade } from '../domain/history';
import type { ReplayCosts, ReplayMode, ReplayPropRules, ReplayRisk, ReplayStatus, ReplayTradeSide } from '../domain/replay-session';

/** A replay_sessions row as Drizzle returns it (NUMERIC stays a string). */
export type ReplaySessionRecord = {
  id: string;
  userId: string;
  name: string;
  description: string | null;
  mode: ReplayMode;
  status: ReplayStatus;
  currency: string;
  startingBalance: string;
  rangeStart: number;
  rangeEnd: number;
  symbols: string[];
  costs: ReplayCosts;
  risk: ReplayRisk;
  propRules: ReplayPropRules | null;
  clockTime: number;
  state: unknown;
  shareToken: string | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  attemptOf: string | null;
  attemptNo: number;
  createdAt: Date;
  updatedAt: Date;
};

/** Fields PATCH may change; status can only become ARCHIVED. */
export type ReplaySessionPatch = {
  name?: string;
  description?: string | null;
  status?: 'ARCHIVED';
  costs?: ReplayCosts;
  risk?: ReplayRisk;
};

/** A validated trade, in the repository's camelCase shape. */
export type ReplayTradeUpsert = {
  seq: number;
  symbolKey: string;
  side: ReplayTradeSide;
  qty: number;
  entryPrice: number;
  exitPrice: number;
  entryTime: number;
  exitTime: number;
  gross: number;
  charges: number;
  net: number;
  initialRisk?: number | null;
  rMultiple?: number | null;
  mae?: number | null;
  mfe?: number | null;
  exitReason?: string | null;
  entryType?: EntryType | null;
  legs: unknown[];
  notes?: string | null;
  tags: string[];
  playbookId?: string | null;
  checklist?: unknown;
};

/** Totals over a session's closed, non-voided trades. `net` is money; `avgR` is null with no R multiples. */
export type ReplaySessionStats = { trades: number; wins: number; net: number; avgR: number | null };

export type ReplaySessionRepository = {
  /** Newest first, by updated_at. */
  list(userId: string): Promise<ReplaySessionRecord[]>;
  /** Result totals per session over its non-voided trades; sessions without trades are absent. */
  tradeStats(userId: string): Promise<Map<string, ReplaySessionStats>>;
  /** Scoped to the owner: another user's session is null, never someone else's row. */
  get(userId: string, id: string): Promise<ReplaySessionRecord | null>;
  create(input: {
    userId: string;
    name: string;
    mode: ReplayMode;
    currency: string;
    startingBalance: number;
    rangeStart: number;
    rangeEnd: number;
    symbols: string[];
    costs: ReplayCosts;
    risk: ReplayRisk;
    propRules?: ReplayPropRules | null;
    clockTime: number;
    attemptOf?: string | null;
    attemptNo?: number;
  }): Promise<ReplaySessionRecord>;
  /** Every attempt of a family: the first attempt `rootId` and the sessions whose attempt_of is it, by attempt_no. */
  family(userId: string, rootId: string): Promise<ReplaySessionRecord[]>;
  /** Sets started_at / finished_at where still null; returns the row (null when not this user's). */
  markStarted(userId: string, id: string): Promise<ReplaySessionRecord | null>;
  markFinished(userId: string, id: string): Promise<ReplaySessionRecord | null>;
  /** Null when the id does not exist for this user. */
  update(userId: string, id: string, patch: ReplaySessionPatch): Promise<ReplaySessionRecord | null>;
  /** False when nothing was deleted (unknown id or another user's session). */
  delete(userId: string, id: string): Promise<boolean>;
  saveState(userId: string, id: string, state: { clockTime: number; state: unknown }): Promise<boolean>;
  /**
   * One transaction: move the clock to `to` and void the session's trades that closed after it
   * (voided_at is set only where it is still null). Null when the session is not this user's.
   */
  rewind(input: { userId: string; id: string; to: number }): Promise<{ clockTime: number; voided: number } | null>;
  /** Sets (or clears, with null) the public share token. Null when the session is not this user's. */
  setShareToken(userId: string, id: string, token: string | null): Promise<ReplaySessionRecord | null>;
  /** The session behind a public share token, whoever owns it. */
  findByShareToken(token: string): Promise<ReplaySessionRecord | null>;
};

/** A replay_trades row as Drizzle returns it (NUMERIC stays a string). */
export type ReplayTradeRecord = {
  id: string;
  sessionId: string;
  userId: string;
  seq: number;
  symbolKey: string;
  side: ReplayTradeSide;
  qty: string;
  entryPrice: string;
  exitPrice: string;
  entryTime: number;
  exitTime: number;
  gross: string;
  charges: string;
  net: string;
  initialRisk: string | null;
  rMultiple: string | null;
  mae: string | null;
  mfe: string | null;
  exitReason: string | null;
  entryType: string | null;
  legs: unknown;
  voidedAt: Date | null;
  notes: string | null;
  tags: string[];
  playbookId: string | null;
  checklist: unknown;
  createdAt: Date;
  updatedAt: Date;
};

/** Practice results of one user since a date, grouped. `avgR` is null when no trade was sized by risk. */
export type PracticeGroup = { key: string; trades: number; wins: number; avgR: number | null };
export type PracticeStats = { symbols: PracticeGroup[]; sides: PracticeGroup[]; tags: PracticeGroup[] };

export type ReplayTradeRepository = {
  /** Non-voided trades saved since `since`, by symbol, side and tag; most traded first. */
  practiceStats(userId: string, since: Date): Promise<PracticeStats>;
  /**
   * Inserts every trade, updating the existing row when (session_id, seq) is already there.
   * A seq repeated inside one call is applied once, last write wins. Returns rows written.
   * Re-saving a seq that a rewind voided brings it back (voided_at is cleared).
   */
  upsertMany(input: { sessionId: string; userId: string; trades: ReplayTradeUpsert[] }): Promise<number>;
  /** The session's trades ordered by seq, scoped to the owner; voided rows only when asked for. */
  list(input: { sessionId: string; userId: string; includeVoided?: boolean }): Promise<ReplayTradeRecord[]>;
  /** Journal fields only. Null when the trade is not in this user's session. */
  updateJournal(input: {
    sessionId: string;
    userId: string;
    tradeId: string;
    patch: { notes?: string | null; tags?: string[]; playbookId?: string | null; checklist?: unknown };
  }): Promise<ReplayTradeRecord | null>;
};

export type ReplayPlaybookRecord = {
  id: string;
  userId: string;
  name: string;
  description: string | null;
  checklist: string[];
  createdAt: Date;
  updatedAt: Date;
};

export type ReplayPlaybookRepository = {
  list(userId: string): Promise<ReplayPlaybookRecord[]>;
  get(userId: string, id: string): Promise<ReplayPlaybookRecord | null>;
  create(input: { userId: string; name: string; description: string | null; checklist: string[] }): Promise<ReplayPlaybookRecord>;
  update(userId: string, id: string, patch: { name?: string; description?: string | null; checklist?: string[] }): Promise<ReplayPlaybookRecord | null>;
  /** False when nothing was deleted. Trades keep the dangling id; the UI shows it as "deleted playbook". */
  delete(userId: string, id: string): Promise<boolean>;
};

export type ReplayOrderUpsert = {
  orderId: number;
  symbolKey: string;
  side: 'BUY' | 'SELL';
  orderType: EntryType;
  qty: number;
  price: number | null;
  placedTime: number;
  cancelledTime: number;
};

/** Everything that spans a user's sessions. Every method is scoped to the owner. */
export type ReplayHistoryRepository = {
  sessions(userId: string): Promise<HistorySession[]>;
  /** Non-voided trades of every session. */
  trades(userId: string): Promise<HistoryTrade[]>;
  orders(userId: string): Promise<HistoryOrder[]>;
  activity(userId: string): Promise<ActivityDay[]>;
  /** Idempotent by (session, symbol, order id). Returns rows written. */
  upsertOrders(input: { sessionId: string; userId: string; orders: ReplayOrderUpsert[] }): Promise<number>;
  addActivity(input: { sessionId: string; userId: string; day: string; activeMs: number }): Promise<void>;
  /** Adds and removes tags on the user's trades among `ids` (20 tags at most). Returns trades changed. */
  tagTrades(input: { userId: string; ids: string[]; add: string[]; remove: string[] }): Promise<number>;
};
