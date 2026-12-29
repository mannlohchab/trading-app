import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { users } from '../../src/db/schema/identity/users';
import { aiInsights } from '../../src/db/schema';
import type { AppDatabase } from '../../src/db/types';
import { DrizzleInsightRepository } from '../../src/modules/ai/infrastructure/drizzle-insight.repository';
import { InsightService } from '../../src/modules/ai/application/insight.service';
import { createReviewTools } from '../../src/modules/ai/application/review-tools';
import type { Finding, Insight, InsightEvidence, PatternTrade } from '../../src/modules/ai/domain/insights';
import { INSIGHT_LIMITS } from '../../src/modules/ai/domain/insights';
import type { InsightRepository, TradeHistorySource } from '../../src/modules/ai/application/memory-ports';
import type { TradeStats } from '../../src/modules/ai/domain/trading-patterns';
import { createTestDb } from '../helpers/test-db';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type Db = AppDatabase;

function makeEvidence(over: Partial<InsightEvidence> = {}): InsightEvidence {
  return {
    trades: 100, sample: 30, winRate: 0.4, baselineWinRate: 0.5,
    avgR: -0.2, baselineAvgR: 0.5, net: -400,
    tradeIds: ['t1', 't2'], from: 1000, to: 2000,
    ...over,
  };
}

function makeFinding(over: Partial<Finding> = {}): Finding {
  return {
    key: 'side:SHORT:weak',
    title: 'Your shorts lose more often than your longs',
    detail: '30 of 100 shorts won (30 %) vs 50 % baseline.',
    evidence: makeEvidence(),
    strength: 0.8,
    ...over,
  };
}

function makeTrade(over: Partial<PatternTrade> = {}): PatternTrade {
  return {
    id: `tr-${Math.random().toString(36).slice(2)}`,
    sessionId: 's1',
    symbol: 'FX:EURUSD',
    side: 'LONG',
    entryTime: Date.now() - 3600_000,
    exitTime: Date.now() - 1800_000,
    net: 100,
    rMultiple: 1.5,
    tags: [],
    entryType: 'breakout',
    takenAt: Date.now() - 3600_000,
    ...over,
  };
}

// A minimal fake history source.
function fakeHistory(trades: PatternTrade[] = []): TradeHistorySource {
  return { trades: async () => trades };
}

// A minimal fake find function that returns the given findings.
function fakeFind(findings: Finding[]) {
  return (_trades: PatternTrade[]) => findings;
}

// Fake stats always return zeros.
function fakeStats(_trades: PatternTrade[]): TradeStats {
  return {
    trades: _trades.length, wins: 0, winRate: 0, net: 0, avgR: null,
    from: null, to: null,
    sides: [], symbols: [], sessions: [], weekdays: [], tags: [],
  };
}

// ---------------------------------------------------------------------------
// Repository tests (real PGlite database)
// ---------------------------------------------------------------------------

// Insert a minimal user row directly — avoids spinning up the full app.
async function insertUser(db: AppDatabase): Promise<string> {
  const [row] = await (db as any)
    .insert(users)
    .values({
      name: `Test-${Date.now()}-${Math.random()}`,
      status: 'ACTIVE',
      phoneNumberVerified: true,
      phoneVerifiedAt: new Date(),
      phoneNumber: `+91771${String(10000000 + Math.floor(Math.random() * 89999999)).slice(-8)}`,
    })
    .returning({ id: users.id });
  return row!.id as string;
}

describe('DrizzleInsightRepository', () => {
  let closeDb: () => void;
  let db: Db;
  let repo: DrizzleInsightRepository;
  let userId: string;
  let otherId: string;

  beforeAll(async () => {
    const tdb = await createTestDb();
    db = tdb.appDb;
    closeDb = tdb.close;
    repo = new DrizzleInsightRepository(db);
    userId = await insertUser(db);
    otherId = await insertUser(db);
  });

  afterAll(() => closeDb());

  test('sync inserts new findings as NEW', async () => {
    const f = makeFinding();
    const insights = await repo.sync(userId, [f]);
    expect(insights).toHaveLength(1);
    expect(insights[0]).toMatchObject({
      key: f.key,
      title: f.title,
      detail: f.detail,
      status: 'NEW',
    });
    expect(insights[0]!.evidence.trades).toBe(100);
    expect(insights[0]!.evidence.tradeIds).toEqual(['t1', 't2']);
  });

  test('sync with changed detail updates and keeps a CONFIRMED status', async () => {
    // Confirm the existing insight first.
    const [before] = await repo.list(userId);
    await repo.setStatus(userId, before!.id, 'CONFIRMED');

    const updated = makeFinding({ detail: 'Updated detail sentence.' });
    const insights = await repo.sync(userId, [updated]);
    expect(insights).toHaveLength(1);
    expect(insights[0]!.detail).toBe('Updated detail sentence.');
    expect(insights[0]!.status).toBe('CONFIRMED');
  });

  test('patterns the trades stopped showing are deleted, confirmed or not; DISMISSED ones stay', async () => {
    // Reset: clean the user's rows.
    await db.delete(aiInsights).where(eq(aiInsights.userId, userId));

    // Insert three rows: one NEW (key-a), one CONFIRMED (key-b), one DISMISSED (key-c).
    await repo.sync(userId, [
      makeFinding({ key: 'key-a', title: 'A' }),
      makeFinding({ key: 'key-b', title: 'B' }),
      makeFinding({ key: 'key-c', title: 'C' }),
    ]);
    const rows = await repo.list(userId);
    await repo.setStatus(userId, rows.find(r => r.key === 'key-b')!.id, 'CONFIRMED');
    await repo.setStatus(userId, rows.find(r => r.key === 'key-c')!.id, 'DISMISSED');

    // Sync with only key-b (key-a and key-c are absent now).
    const after = await repo.sync(userId, [makeFinding({ key: 'key-b', title: 'B updated' })]);

    const keys = after.map(r => r.key);
    // key-a was NEW → deleted.
    expect(keys).not.toContain('key-a');
    // key-b is still found, so it stays confirmed; key-c stays so it is never raised again.
    expect(after.find(r => r.key === 'key-b')!.status).toBe('CONFIRMED');
    expect(keys).toContain('key-c');

    // A confirmed pattern the trades no longer show goes too: it is not a habit any more.
    const gone = (await repo.sync(userId, [])).map(r => r.key);
    expect(gone).toEqual(['key-c']);
  });

  test('keys are unique per user; a second sync for the same key updates, not inserts', async () => {
    await db.delete(aiInsights).where(eq(aiInsights.userId, userId));
    await repo.sync(userId, [makeFinding({ key: 'dup', title: 'First' })]);
    await repo.sync(userId, [makeFinding({ key: 'dup', title: 'Second' })]);
    const rows = await repo.list(userId);
    const dup = rows.filter(r => r.key === 'dup');
    expect(dup).toHaveLength(1);
    expect(dup[0]!.title).toBe('Second');
  });

  test('setStatus on another user\'s id returns null', async () => {
    // Insert a row for the other user.
    await repo.sync(otherId, [makeFinding({ key: 'other-key', title: 'Other' })]);
    const [otherRow] = await repo.list(otherId);
    // userId cannot touch otherId's row.
    const result = await repo.setStatus(userId, otherRow!.id, 'CONFIRMED');
    expect(result).toBeNull();
    // The other user's row is unchanged.
    const [unchanged] = await repo.list(otherId);
    expect(unchanged!.status).toBe('NEW');
  });

  test('non-UUID id returns null from setStatus', async () => {
    expect(await repo.setStatus(userId, 'not-a-uuid', 'CONFIRMED')).toBeNull();
    expect(await repo.setStatus(userId, '', 'NEW')).toBeNull();
  });

  test('list returns only the requesting user\'s rows', async () => {
    // Both users have rows from previous tests; each should only see their own.
    const mine = await repo.list(userId);
    const theirs = await repo.list(otherId);
    const myIds = new Set(mine.map(r => r.id));
    const theirIds = new Set(theirs.map(r => r.id));
    expect([...myIds].some(id => theirIds.has(id))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// InsightService tests (fake repository, fake history, fake clock)
// ---------------------------------------------------------------------------

class FakeInsightRepository implements InsightRepository {
  rows: Insight[] = [];
  throws = false;

  async list(_userId: string, options?: { status?: string[] }) {
    if (this.throws) throw new Error('repo error');
    if (options?.status?.length) {
      return this.rows.filter(r => (options.status as string[]).includes(r.status));
    }
    return [...this.rows];
  }

  async sync(_userId: string, findings: Finding[]): Promise<Insight[]> {
    const now = new Date();
    // Simple: replace all rows with new ones (good enough for service tests).
    this.rows = findings.map((f, i) => ({
      id: `id-${i}`,
      key: f.key,
      title: f.title,
      detail: f.detail,
      evidence: f.evidence,
      status: 'NEW' as const,
      createdAt: now,
      updatedAt: now,
    }));
    return [...this.rows];
  }

  async setStatus(userId: string, id: string, status: Insight['status']): Promise<Insight | null> {
    const row = this.rows.find(r => r.id === id);
    if (!row) return null;
    row.status = status;
    return { ...row };
  }
}

describe('InsightService', () => {
  let insightRepo: FakeInsightRepository;
  let service: InsightService;
  let clock: { t: number; now: () => Date };

  beforeEach(() => {
    insightRepo = new FakeInsightRepository();
    clock = { t: 1_000_000, now: () => new Date(clock.t) };
    service = new InsightService({
      insights: insightRepo,
      history: fakeHistory([makeTrade(), makeTrade(), makeTrade()]),
      find: fakeFind([makeFinding({ key: 'k1' }), makeFinding({ key: 'k2' })]),
      now: () => clock.now(),
      staleMs: 60_000,
    });
  });

  test('refresh stores findings and reports the trade count', async () => {
    const result = await service.refresh('u1');
    expect(result.trades).toBe(3);
    expect(result.insights).toHaveLength(2);
    expect(result.insights[0]!.key).toBe('k1');
  });

  test('concurrent refresh calls share the same promise', async () => {
    let calls = 0;
    const counting = new InsightService({
      insights: insightRepo,
      history: { trades: async () => { calls++; return []; } },
      find: fakeFind([]),
      now: () => clock.now(),
    });
    // Fire two at the same time.
    const [a, b] = await Promise.all([counting.refresh('u1'), counting.refresh('u1')]);
    expect(calls).toBe(1);
    expect(a).toBe(b);
  });

  test('forPrompt puts CONFIRMED before NEW and excludes DISMISSED', async () => {
    // Seed the repo with mixed statuses.
    const now = new Date();
    insightRepo.rows = [
      { id: '1', key: 'a', title: 'A', detail: '', evidence: makeEvidence(), status: 'NEW', createdAt: now, updatedAt: now },
      { id: '2', key: 'b', title: 'B', detail: '', evidence: makeEvidence(), status: 'CONFIRMED', createdAt: now, updatedAt: now },
      { id: '3', key: 'c', title: 'C', detail: '', evidence: makeEvidence(), status: 'DISMISSED', createdAt: now, updatedAt: now },
      { id: '4', key: 'd', title: 'D', detail: '', evidence: makeEvidence(), status: 'NEW', createdAt: now, updatedAt: now },
    ];

    const result = await service.forPrompt('u1');
    // CONFIRMED first.
    expect(result[0]!.status).toBe('CONFIRMED');
    expect(result.some(i => i.status === 'DISMISSED')).toBe(false);
    expect(result.length).toBeLessThanOrEqual(INSIGHT_LIMITS.promptMax);
    // B (CONFIRMED) should be first.
    expect(result[0]!.id).toBe('2');
  });

  test('forPrompt caps at promptMax', async () => {
    const now = new Date();
    insightRepo.rows = Array.from({ length: INSIGHT_LIMITS.promptMax + 3 }, (_, i) => ({
      id: `${i}`,
      key: `k${i}`,
      title: `T${i}`,
      detail: '',
      evidence: makeEvidence(),
      status: 'NEW' as const,
      createdAt: now,
      updatedAt: now,
    }));
    const result = await service.forPrompt('u1');
    expect(result).toHaveLength(INSIGHT_LIMITS.promptMax);
  });

  test('forPrompt triggers a background refresh when stale', async () => {
    // Never refreshed → stale immediately.
    let refreshed = false;
    const tracking = new InsightService({
      insights: insightRepo,
      history: { trades: async () => { refreshed = true; return []; } },
      find: fakeFind([]),
      now: () => clock.now(),
      staleMs: 60_000,
    });
    await tracking.forPrompt('u1');
    // The refresh runs in the background; we need to let microtasks drain.
    await new Promise(r => setTimeout(r, 10));
    expect(refreshed).toBe(true);
  });

  test('forPrompt does not trigger a refresh when fresh', async () => {
    // Trigger a real refresh first to record the time.
    await service.refresh('u1');
    let calls = 0;
    const spied = new InsightService({
      insights: insightRepo,
      history: { trades: async () => { calls++; return []; } },
      find: fakeFind([]),
      now: () => clock.now(),
      staleMs: 60_000,
    });
    // Warm up: record refresh time.
    await spied.refresh('u1');
    calls = 0;

    // Within staleMs → no background refresh.
    clock.t += 30_000;
    await spied.forPrompt('u1');
    await new Promise(r => setTimeout(r, 10));
    expect(calls).toBe(0);
  });

  test('forPrompt returns [] without throwing when the repository throws', async () => {
    insightRepo.throws = true;
    const errors: unknown[] = [];
    const failService = new InsightService({
      insights: insightRepo,
      history: fakeHistory([]),
      find: fakeFind([]),
      now: () => clock.now(),
      log: (_msg, err) => errors.push(err),
    });
    // Warm up the last-refresh entry so we don't start a background refresh.
    insightRepo.throws = false;
    await failService.refresh('u1');
    insightRepo.throws = true;

    const result = await failService.forPrompt('u1');
    expect(result).toEqual([]);
    // The error should have been logged.
    expect(errors.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// createReviewTools tests (fake history, fake stats, fake service)
// ---------------------------------------------------------------------------

function makeService(overrides: Partial<{ insights: Insight[] }> = {}) {
  const fakeRepo = new FakeInsightRepository();
  if (overrides.insights) fakeRepo.rows = overrides.insights;
  const svc = new InsightService({
    insights: fakeRepo,
    history: fakeHistory([]),
    find: fakeFind([]),
  });
  return { svc, fakeRepo };
}

async function callTool(tools: ReturnType<typeof createReviewTools>, name: string, args: unknown) {
  const tool = tools.find(t => t.spec.name === name);
  if (!tool) throw new Error(`tool ${name} not found`);
  return tool.run(args);
}

describe('createReviewTools', () => {
  const BASE_NOW = new Date('2024-06-01T12:00:00.000Z');

  // Trades spread across the period.
  const trades: PatternTrade[] = [
    makeTrade({ id: 'tr1', symbol: 'FX:EURUSD', side: 'LONG', takenAt: BASE_NOW.getTime() - 2 * 86400_000, net: 100, rMultiple: 1, tags: ['london'], entryType: 'break' }),
    makeTrade({ id: 'tr2', symbol: 'FX:GBPUSD', side: 'SHORT', takenAt: BASE_NOW.getTime() - 1 * 86400_000, net: -50, rMultiple: -0.5, tags: [], entryType: null }),
    makeTrade({ id: 'tr3', symbol: 'FX:EURUSD', side: 'LONG', takenAt: BASE_NOW.getTime() - 10_000, net: 200, rMultiple: 2, tags: ['london'], entryType: 'break' }),
    // Outside the 3-day window (5 days ago).
    makeTrade({ id: 'tr4', symbol: 'FX:EURUSD', side: 'LONG', takenAt: BASE_NOW.getTime() - 5 * 86400_000, net: 50, rMultiple: 0.5 }),
  ];

  function makeTools(extraInsights: Insight[] = []) {
    const { svc } = makeService({ insights: extraInsights });
    return createReviewTools(
      { service: svc, history: fakeHistory(trades), stats: fakeStats, now: () => BASE_NOW },
      'u1',
    );
  }

  test('review_my_trading filters by period (days)', async () => {
    const tools = makeTools();
    const { result } = await callTool(tools, 'review_my_trading', { days: 3, limit: 10 });
    const r = result as { trades: { id: string }[]; period: { days: number } };
    // tr1, tr2, tr3 are within 3 days; tr4 is not.
    expect(r.trades.map(t => t.id)).not.toContain('tr4');
    expect(r.trades.length).toBe(3);
    expect(r.period.days).toBe(3);
  });

  test('review_my_trading filters by symbol (case-insensitive, colon prefix)', async () => {
    const tools = makeTools();
    const { result } = await callTool(tools, 'review_my_trading', { days: 30, symbol: 'eurusd', limit: 10 });
    const r = result as { trades: { id: string; symbol: string }[] };
    expect(r.trades.every(t => t.symbol.toLowerCase() === 'eurusd')).toBe(true);
    expect(r.trades.map(t => t.id)).not.toContain('tr2');
  });

  test('review_my_trading filters by side', async () => {
    const tools = makeTools();
    const { result } = await callTool(tools, 'review_my_trading', { days: 30, side: 'SHORT', limit: 10 });
    const r = result as { trades: { id: string; side: string }[] };
    expect(r.trades.every(t => t.side === 'SHORT')).toBe(true);
    expect(r.trades.map(t => t.id)).toContain('tr2');
  });

  test('review_my_trading respects limit and returns newest first', async () => {
    const tools = makeTools();
    const { result } = await callTool(tools, 'review_my_trading', { days: 30, limit: 2 });
    const r = result as { trades: { id: string }[] };
    expect(r.trades).toHaveLength(2);
    // tr3 is the most recent within the 3 real in-period trades (the trades here use 30-day window).
    expect(r.trades[0]!.id).toBe('tr3');
  });

  test('review_my_trading returns the empty case', async () => {
    const tools = makeTools();
    // Use only 0 days → no trades (or days=1 but far future; easier to use 365 days ago from epoch).
    const emptyTools = createReviewTools(
      { service: makeService().svc, history: fakeHistory([]), stats: fakeStats, now: () => BASE_NOW },
      'u1',
    );
    const { result } = await callTool(emptyTools, 'review_my_trading', { days: 30, limit: 10 });
    const r = result as { trades: unknown[]; note: string };
    expect(r.trades).toEqual([]);
    expect(r.note).toContain('No replay trades');
  });

  test('review_my_trading excludes DISMISSED patterns', async () => {
    const now = new Date();
    const insights: Insight[] = [
      { id: 'ia', key: 'ka', title: 'Active', detail: 'd', evidence: makeEvidence(), status: 'NEW', createdAt: now, updatedAt: now },
      { id: 'ib', key: 'kb', title: 'Gone', detail: 'd', evidence: makeEvidence(), status: 'DISMISSED', createdAt: now, updatedAt: now },
    ];
    const tools = makeTools(insights);
    const { result } = await callTool(tools, 'review_my_trading', { days: 30, limit: 10 });
    const r = result as { patterns: { id: string }[] };
    expect(r.patterns.map(p => p.id)).toContain('ia');
    expect(r.patterns.map(p => p.id)).not.toContain('ib');
  });

  test('set_insight_status succeeds and returns id + status', async () => {
    const now = new Date();
    const insight: Insight = { id: 'x1', key: 'kx', title: 'T', detail: 'd', evidence: makeEvidence(), status: 'NEW', createdAt: now, updatedAt: now };
    const { svc } = makeService({ insights: [insight] });
    const tools = createReviewTools({ service: svc, history: fakeHistory([]), stats: fakeStats }, 'u1');
    const { result } = await callTool(tools, 'set_insight_status', { id: 'x1', status: 'CONFIRMED' });
    expect(result).toMatchObject({ id: 'x1', status: 'CONFIRMED' });
  });

  test('set_insight_status throws ToolInputError for unknown id', async () => {
    const tools = makeTools();
    await expect(callTool(tools, 'set_insight_status', { id: 'does-not-exist', status: 'DISMISSED' }))
      .rejects.toThrow('No pattern with that id');
  });

  test('review_my_trading is marked parallel', () => {
    const tools = makeTools();
    const reviewTool = tools.find(t => t.spec.name === 'review_my_trading');
    expect(reviewTool?.parallel).toBe(true);
  });
});
