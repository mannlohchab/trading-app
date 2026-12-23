// Trade intake: the client simulates fills and the clock, the server stores what it receives and
// keeps it inside the session's range. Idempotent by (session_id, seq), so a retried save updates
// the row instead of adding a second trade. Framework-free: zod validation, ports for storage.
import { notFound, ReplayError, sessionFinished } from '../domain/errors';
import { MAX_TRADES_PER_CALL, addReplayTradesSchema, parseBody, patchReplayTradeSchema, type ReplayTradeInput } from '../domain/replay-session';
import type { ReplayPlaybookRepository, ReplaySessionRepository, ReplayTradeRecord, ReplayTradeRepository, ReplayTradeUpsert } from './ports';

/** The request's snake_case trade, in the repository's camelCase shape. */
const toUpsert = (trade: ReplayTradeInput): ReplayTradeUpsert => ({
  seq: trade.seq,
  symbolKey: trade.symbol_key,
  side: trade.side,
  qty: trade.qty,
  entryPrice: trade.entry_price,
  exitPrice: trade.exit_price,
  entryTime: trade.entry_time,
  exitTime: trade.exit_time,
  gross: trade.gross,
  charges: trade.charges,
  net: trade.net,
  initialRisk: trade.initial_risk ?? null,
  rMultiple: trade.r_multiple ?? null,
  mae: trade.mae ?? null,
  mfe: trade.mfe ?? null,
  exitReason: trade.exit_reason ?? null,
  entryType: trade.entry_type ?? null,
  legs: trade.legs,
  notes: trade.notes ?? null,
  tags: trade.tags,
  playbookId: trade.playbook_id ?? null,
  checklist: trade.checklist ?? null,
});

export class ReplayTradeService {
  constructor(
    private readonly sessions: ReplaySessionRepository,
    private readonly trades: ReplayTradeRepository,
    private readonly playbooks?: ReplayPlaybookRepository,
  ) {}

  /** How the user's practice trades went since `since`, grouped (for the assistant's context). */
  practiceStats(userId: string, since: Date) {
    return this.trades.practiceStats(userId, since);
  }

  /** Journal edit: notes, tags, playbook and checklist of one stored trade. */
  async patch(userId: string, sessionId: string, tradeId: string, body: unknown) {
    const input = parseBody(patchReplayTradeSchema, body);
    if (input.playbook_id && this.playbooks && !(await this.playbooks.get(userId, input.playbook_id))) {
      throw new ReplayError('VALIDATION_ERROR', 'Some fields are invalid.', { playbook_id: 'Unknown playbook.' });
    }
    const row = await this.trades.updateJournal({
      sessionId, userId, tradeId,
      patch: {
        notes: input.notes,
        tags: input.tags ? [...new Set(input.tags)] : undefined,
        playbookId: input.playbook_id,
        checklist: input.checklist,
      },
    });
    if (!row) throw notFound();
    return tradeView(row);
  }

  async add(userId: string, sessionId: string, body: unknown) {
    // Ownership first: someone else's session is a 404, whatever the body says.
    const session = await this.sessions.get(userId, sessionId);
    if (!session) throw notFound();
    if (session.finishedAt) throw sessionFinished();
    const raw = body && typeof body === 'object' && Array.isArray((body as { trades?: unknown }).trades)
      ? (body as { trades: unknown[] }).trades
      : null;
    if (raw && raw.length > MAX_TRADES_PER_CALL) {
      throw new ReplayError('TOO_MANY_TRADES', `At most ${MAX_TRADES_PER_CALL} trades per request.`);
    }
    const trades = parseBody(addReplayTradesSchema, body).trades;
    for (const trade of trades) {
      const inside = (time: number) => time >= session.rangeStart && time <= session.rangeEnd;
      if (!inside(trade.entry_time) || !inside(trade.exit_time)) {
        throw new ReplayError(
          'OUT_OF_RANGE',
          `Trade ${trade.seq}: entry_time and exit_time must be inside the session range.`,
        );
      }
    }
    // One row per seq even when a single call repeats it; last write wins.
    const upserts = [...new Map(trades.map(trade => [trade.seq, trade])).values()].map(toUpsert);
    const upserted = await this.trades.upsertMany({ sessionId: session.id, userId, trades: upserts });
    return { ok: true, upserted };
  }

  /** The session's trades ordered by seq, in the API's snake_case shape; voided rows only when asked. */
  async list(userId: string, sessionId: string, includeVoided: boolean) {
    const session = await this.sessions.get(userId, sessionId);
    if (!session) throw notFound();
    const rows = await this.trades.list({ sessionId: session.id, userId, includeVoided });
    return rows.map(tradeView);
  }
}

/** NUMERIC columns come back as strings; the terminal simulates in JS floats, so convert here. */
const num = (value: string | null) => (value === null ? null : Number(value));

/** A stored trade as the API reports it: the same snake_case shape POST accepts, plus bookkeeping. */
export const tradeView = (row: ReplayTradeRecord) => ({
  id: row.id,
  seq: row.seq,
  symbol_key: row.symbolKey,
  side: row.side,
  qty: Number(row.qty),
  entry_price: Number(row.entryPrice),
  exit_price: Number(row.exitPrice),
  entry_time: row.entryTime,
  exit_time: row.exitTime,
  gross: Number(row.gross),
  charges: Number(row.charges),
  net: Number(row.net),
  initial_risk: num(row.initialRisk),
  r_multiple: num(row.rMultiple),
  mae: num(row.mae),
  mfe: num(row.mfe),
  exit_reason: row.exitReason,
  entry_type: row.entryType ?? null,
  legs: row.legs ?? [],
  /** Unix ms of the rewind that voided it, or null for a live trade. */
  voided_at: row.voidedAt ? row.voidedAt.getTime() : null,
  notes: row.notes,
  tags: row.tags,
  playbook_id: row.playbookId,
  checklist: row.checklist ?? null,
  created_at: row.createdAt.getTime(),
  updated_at: row.updatedAt.getTime(),
});
