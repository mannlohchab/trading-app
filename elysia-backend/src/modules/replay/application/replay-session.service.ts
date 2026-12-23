// Session lifecycle: create, list, read, patch, delete and state saves. Framework-free — zod
// validation from the domain, storage through ports; the HTTP layer only translates.
import { notFound, ReplayError, sessionFinished } from '../domain/errors';
import {
  MAX_STATE_BYTES,
  createReplaySessionSchema,
  parseBody,
  phaseOf,
  patchReplaySessionSchema,
  putReplayStateSchema,
  rewindReplaySchema,
} from '../domain/replay-session';
import type { ReplaySessionPatch, ReplaySessionRecord, ReplaySessionRepository } from './ports';

/** List and PATCH shape: everything the terminal needs to open a session except its state. */
const summary = (row: ReplaySessionRecord) => ({
  id: row.id,
  name: row.name,
  description: row.description ?? null,
  mode: row.mode,
  status: row.status,
  currency: row.currency,
  // The terminal simulates in JS floats, so the API hands back numbers; the database keeps NUMERIC.
  starting_balance: Number(row.startingBalance),
  range_start: row.rangeStart,
  range_end: row.rangeEnd,
  symbols: row.symbols,
  costs: row.costs,
  risk: row.risk,
  prop_rules: row.propRules ?? null,
  clock_time: row.clockTime,
  share_token: row.shareToken ?? null,
  phase: phaseOf(row),
  started_at: row.startedAt ? row.startedAt.getTime() : null,
  finished_at: row.finishedAt ? row.finishedAt.getTime() : null,
  attempt_of: row.attemptOf ?? null,
  attempt_no: row.attemptNo,
  created_at: row.createdAt.getTime(),
  updated_at: row.updatedAt.getTime(),
});

/** GET shape: the same, plus the opaque client state. */
const detail = (row: ReplaySessionRecord) => ({ ...summary(row), state: row.state ?? {} });

export class ReplaySessionService {
  constructor(private readonly sessions: ReplaySessionRepository) {}

  /** Newest first (updated_at), without state, with result totals over the non-voided trades. */
  async list(userId: string) {
    const [rows, stats] = await Promise.all([this.sessions.list(userId), this.sessions.tradeStats(userId)]);
    return rows.map(row => {
      const s = stats.get(row.id);
      return { ...summary(row), stats: { trades: s?.trades ?? 0, wins: s?.wins ?? 0, net: s?.net ?? 0, avg_r: s?.avgR ?? null } };
    });
  }

  async create(userId: string, body: unknown) {
    const input = parseBody(createReplaySessionSchema, body);
    const row = await this.sessions.create({
      userId,
      name: input.name,
      mode: input.mode,
      currency: input.currency,
      startingBalance: input.starting_balance,
      rangeStart: input.range_start,
      rangeEnd: input.range_end,
      symbols: input.symbols,
      costs: input.costs,
      risk: input.risk,
      propRules: input.prop_rules ?? null,
      // A new session always starts at the beginning of its range.
      clockTime: input.range_start,
    });
    return detail(row);
  }

  /** The session with its state, plus every attempt of its family (re-attempts of the same setup). */
  async get(userId: string, id: string) {
    const row = await this.sessions.get(userId, id);
    if (!row) throw notFound();
    const [family, stats] = await Promise.all([
      this.sessions.family(userId, row.attemptOf ?? row.id),
      this.sessions.tradeStats(userId),
    ]);
    const attempts = family.map(a => {
      const s = stats.get(a.id);
      return {
        id: a.id,
        attempt_no: a.attemptNo,
        phase: phaseOf(a),
        started_at: a.startedAt ? a.startedAt.getTime() : null,
        finished_at: a.finishedAt ? a.finishedAt.getTime() : null,
        stats: { trades: s?.trades ?? 0, wins: s?.wins ?? 0, net: s?.net ?? 0, avg_r: s?.avgR ?? null },
      };
    });
    return { ...detail(row), attempts };
  }

  /** Start session: marks it started (idempotent). A finished session cannot start again. */
  async start(userId: string, id: string) {
    const row = await this.sessions.get(userId, id);
    if (!row) throw notFound();
    if (row.finishedAt) throw sessionFinished();
    const started = await this.sessions.markStarted(userId, id);
    if (!started) throw notFound();
    return summary(started);
  }

  /** Finish session: from now on its trades, clock and state are read-only. Idempotent. */
  async finish(userId: string, id: string) {
    const row = await this.sessions.markFinished(userId, id);
    if (!row) throw notFound();
    return summary(row);
  }

  /**
   * Re-attempt: a new, not yet started session with the same setup, linked to the family's first
   * attempt and numbered after the newest one. The earlier attempts keep their results.
   */
  async reattempt(userId: string, id: string) {
    const source = await this.sessions.get(userId, id);
    if (!source) throw notFound();
    const rootId = source.attemptOf ?? source.id;
    const family = await this.sessions.family(userId, rootId);
    const attemptNo = Math.max(source.attemptNo, ...family.map(a => a.attemptNo)) + 1;
    const row = await this.sessions.create({
      userId,
      name: source.name,
      mode: source.mode,
      currency: source.currency,
      startingBalance: Number(source.startingBalance),
      rangeStart: source.rangeStart,
      rangeEnd: source.rangeEnd,
      symbols: source.symbols,
      costs: source.costs,
      risk: source.risk,
      propRules: source.propRules ?? null,
      clockTime: source.rangeStart,
      attemptOf: rootId,
      attemptNo,
    });
    return detail(row);
  }

  /** The session, or 404; SESSION_FINISHED (409) when it is finished. For writes that change the replay. */
  async writable(userId: string, id: string) {
    const row = await this.sessions.get(userId, id);
    if (!row) throw notFound();
    if (row.finishedAt) throw sessionFinished();
    return row;
  }

  async patch(userId: string, id: string, body: unknown) {
    const input = parseBody(patchReplaySessionSchema, body);
    const patch: ReplaySessionPatch = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.description !== undefined) patch.description = input.description || null;
    if (input.status !== undefined) patch.status = input.status;
    if (input.costs !== undefined) patch.costs = input.costs;
    if (input.risk !== undefined) patch.risk = input.risk;
    const row = await this.sessions.update(userId, id, patch);
    if (!row) throw notFound();
    return summary(row);
  }

  async remove(userId: string, id: string) {
    if (!(await this.sessions.delete(userId, id))) throw notFound();
    return { ok: true };
  }

  /** Saves the replay clock and the client's opaque state; the state is capped at 512 KB. */
  async saveState(userId: string, id: string, body: unknown) {
    const input = parseBody(putReplayStateSchema, body);
    if (new TextEncoder().encode(JSON.stringify(input.state)).length > MAX_STATE_BYTES) {
      throw new ReplayError('STATE_TOO_LARGE', 'State must be 512 KB or smaller.');
    }
    await this.writable(userId, id);
    const saved = await this.sessions.saveState(userId, id, { clockTime: input.clock_time, state: input.state });
    if (!saved) throw notFound();
    return { ok: true };
  }

  /**
   * Jumps the clock back and voids every trade of the session that closed after it, so the
   * terminal can re-play the same bar range. Prop sessions never move backwards.
   */
  async rewind(userId: string, id: string, body: unknown) {
    // Ownership first: someone else's session is a 404, whatever the body says.
    const session = await this.writable(userId, id);
    if (session.mode === 'prop') {
      throw new ReplayError('REWIND_NOT_ALLOWED', 'Prop sessions cannot rewind: the clock only moves forward.');
    }
    const input = parseBody(rewindReplaySchema, body);
    if (input.to < session.rangeStart || input.to > session.clockTime) {
      throw new ReplayError(
        'OUT_OF_RANGE',
        `to must be between the session's range start (${session.rangeStart}) and its current clock (${session.clockTime}).`,
      );
    }
    const result = await this.sessions.rewind({ userId, id, to: input.to });
    if (!result) throw notFound();
    return { clock_time: result.clockTime, voided: result.voided };
  }
}
