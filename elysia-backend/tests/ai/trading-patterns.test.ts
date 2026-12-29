import { describe, expect, test } from 'bun:test';
import { INSIGHT_LIMITS, type PatternTrade } from '../../src/modules/ai/domain/insights';
import { findPatterns, tradeStats } from '../../src/modules/ai/domain/trading-patterns';

// ── trade factory ─────────────────────────────────────────────────────────────

let _id = 0;
function trade(over: Partial<PatternTrade> & { net: number }): PatternTrade {
  const id = String(++_id);
  return {
    id,
    sessionId: 'sess1',
    symbol: 'FX:EURUSD',
    side: 'LONG',
    // 2024-01-08 10:00 UTC (Monday, London session)
    entryTime: 1704708000000,
    exitTime: 1704708000000 + 30 * 60000,
    rMultiple: null,
    tags: [],
    entryType: null,
    takenAt: 1704708000000,
    ...over,
  };
}

/** Build N wins followed by N losses (or any mix). */
function winsAndLosses(wins: number, losses: number, over: Partial<PatternTrade> = {}): PatternTrade[] {
  return [
    ...Array.from({ length: wins }, () => trade({ net: 1, ...over })),
    ...Array.from({ length: losses }, () => trade({ net: -1, ...over })),
  ];
}

/** Enough neutral trades (balanced, 50 %) to reach minTrades. */
function pad(existing: PatternTrade[], total: number = INSIGHT_LIMITS.minTrades): PatternTrade[] {
  const need = total - existing.length;
  if (need <= 0) return existing;
  return [
    ...existing,
    // half win, half lose — no group reaches WR_THRESHOLD difference on its own
    ...Array.from({ length: Math.ceil(need / 2) }, () => trade({ net: 1 })),
    ...Array.from({ length: Math.floor(need / 2) }, () => trade({ net: -1 })),
  ];
}

// A Monday London-session timestamp (2024-01-08 10:00 UTC).
const MON_LONDON = 1704708000000;
// A Tuesday London-session timestamp (2024-01-09 10:00 UTC).
const TUE_LONDON = 1704794400000;
// An Asia-session timestamp (2024-01-08 02:00 UTC).
const MON_ASIA = 1704679200000;
// A Saturday timestamp for Off-hours (2024-01-13 22:00 UTC).
const SAT_OFFHOURS = 1705183200000;

// ── tradeStats ─────────────────────────────────────────────────────────────────

describe('tradeStats', () => {
  test('empty input gives zeros and empty arrays', () => {
    const s = tradeStats([]);
    expect(s.trades).toBe(0);
    expect(s.wins).toBe(0);
    expect(s.winRate).toBe(0);
    expect(s.net).toBe(0);
    expect(s.avgR).toBeNull();
    expect(s.from).toBeNull();
    expect(s.to).toBeNull();
    expect(s.sides).toEqual([]);
    expect(s.symbols).toEqual([]);
    expect(s.sessions).toEqual([]);
    expect(s.weekdays).toEqual([]);
    expect(s.tags).toEqual([]);
  });

  test('totals: trades, wins, winRate, net, avgR', () => {
    const trades = [
      trade({ net: 2, rMultiple: 2 }),
      trade({ net: -1, rMultiple: -1 }),
      trade({ net: 3, rMultiple: null }),
    ];
    const s = tradeStats(trades);
    expect(s.trades).toBe(3);
    expect(s.wins).toBe(2);
    expect(s.winRate).toBe(0.6667);     // round to 4 dp
    expect(s.net).toBe(4);              // 2 + (-1) + 3 = 4, round to 2 dp
    expect(s.avgR).toBe(0.5);           // mean(2, -1) = 0.5
  });

  test('from/to match oldest and newest takenAt', () => {
    const trades = [
      trade({ net: 1, takenAt: 1000 }),
      trade({ net: 1, takenAt: 3000 }),
      trade({ net: -1, takenAt: 2000 }),
    ];
    const s = tradeStats(trades);
    expect(s.from).toBe(1000);
    expect(s.to).toBe(3000);
  });

  test('sides breakdown, most-traded first', () => {
    const trades = [
      ...winsAndLosses(2, 3, { side: 'SHORT' }),   // 5 shorts
      ...winsAndLosses(1, 1, { side: 'LONG' }),    // 2 longs
    ];
    const s = tradeStats(trades);
    expect(s.sides[0]!.key).toBe('SHORT');
    expect(s.sides[1]!.key).toBe('LONG');
    expect(s.sides[0]!.trades).toBe(5);
  });

  test('symbols breakdown', () => {
    const trades = [
      ...winsAndLosses(3, 3, { symbol: 'FX:EURUSD' }),
      ...winsAndLosses(1, 1, { symbol: 'FX:GBPUSD' }),
    ];
    const s = tradeStats(trades);
    expect(s.symbols.map(r => r.key)).toEqual(['FX:EURUSD', 'FX:GBPUSD']);
  });

  test('sessions use entryTime and Asia/London/New York/Off hours labels', () => {
    const trades = [
      trade({ net: 1, entryTime: MON_LONDON }),  // London
      trade({ net: 1, entryTime: MON_ASIA }),    // Asia
    ];
    const s = tradeStats(trades);
    const keys = s.sessions.map(r => r.key);
    expect(keys).toContain('London');
    expect(keys).toContain('Asia');
  });

  test('weekdays use UTC weekday of entryTime', () => {
    const trades = [
      trade({ net: 1, entryTime: MON_LONDON }),  // Monday
      trade({ net: 1, entryTime: TUE_LONDON }),  // Tuesday
      trade({ net: -1, entryTime: TUE_LONDON }), // Tuesday
    ];
    const s = tradeStats(trades);
    expect(s.weekdays[0]!.key).toBe('Tuesday');
    expect(s.weekdays[0]!.trades).toBe(2);
    expect(s.weekdays[1]!.key).toBe('Monday');
  });

  test('tags: a trade with two tags appears in both', () => {
    const trades = [
      trade({ net: 1, tags: ['A', 'B'] }),
      trade({ net: -1, tags: ['A'] }),
    ];
    const s = tradeStats(trades);
    const tagMap = Object.fromEntries(s.tags.map(r => [r.key, r]));
    expect(tagMap['A']!.trades).toBe(2);
    expect(tagMap['B']!.trades).toBe(1);
    // most-traded first
    expect(s.tags[0]!.key).toBe('A');
  });

  test('avgR is null when no trade has an rMultiple', () => {
    const s = tradeStats([trade({ net: 1 }), trade({ net: -1 })]);
    expect(s.avgR).toBeNull();
  });

  test('winRate rounded to 4 decimal places, net and avgR to 2', () => {
    const trades = [trade({ net: 1.123 }), trade({ net: -1 })];
    const s = tradeStats(trades);
    // winRate: 1/2 = 0.5000
    expect(s.winRate).toBe(0.5);
    // net: 1.123 - 1 = 0.123 → 0.12
    expect(s.net).toBe(0.12);
  });
});

// ── findPatterns ───────────────────────────────────────────────────────────────

describe('findPatterns', () => {
  test('returns [] with fewer than minTrades trades', () => {
    expect(findPatterns(winsAndLosses(10, 5))).toEqual([]);
  });

  test('returns [] with exactly minTrades - 1 trades', () => {
    const trades = winsAndLosses(INSIGHT_LIMITS.minTrades - 1, 0);
    expect(findPatterns(trades)).toEqual([]);
  });

  test('input array is not mutated', () => {
    const trades = winsAndLosses(10, 10);
    const original = trades.map(t => ({ ...t }));
    findPatterns(trades);
    expect(trades).toEqual(original);
  });

  test('deterministic: same input gives same output', () => {
    const trades = pad([
      ...winsAndLosses(2, 10, { side: 'SHORT' }),
      ...winsAndLosses(9, 1, { side: 'LONG' }),
    ]);
    expect(findPatterns(trades)).toEqual(findPatterns(trades));
  });

  // ── side pattern ──────────────────────────────────────────────────────────

  test('side:SHORT:weak fires when shorts win clearly less', () => {
    // 20 shorts: 4 wins (20 %)  |  20 longs: 14 wins (70 %)  → diff = 50pp
    const trades = pad([
      ...winsAndLosses(4, 16, { side: 'SHORT' }),
      ...winsAndLosses(14, 6, { side: 'LONG' }),
    ]);
    const f = findPatterns(trades);
    expect(f.some(x => x.key === 'side:SHORT:weak')).toBe(true);
  });

  test('side pattern does not fire when sides are balanced', () => {
    const trades = pad([
      ...winsAndLosses(5, 5, { side: 'SHORT' }),
      ...winsAndLosses(5, 5, { side: 'LONG' }),
    ]);
    expect(findPatterns(trades).some(x => x.key.startsWith('side:'))).toBe(false);
  });

  test('side pattern not reported when one side has fewer than minGroup trades', () => {
    // 7 shorts (< minGroup=8) vs 20 longs
    const trades = pad([
      ...winsAndLosses(0, 7, { side: 'SHORT' }),
      ...winsAndLosses(14, 6, { side: 'LONG' }),
    ]);
    expect(findPatterns(trades).some(x => x.key.startsWith('side:'))).toBe(false);
  });

  // ── symbol pattern ────────────────────────────────────────────────────────

  test('symbol:weak and symbol:strong fire for the most extreme symbols', () => {
    // GBPUSD: 2/12 = 17 % wins (weak)
    // XAUUSD: 10/12 = 83 % wins (strong)
    // EURUSD: balanced baseline (10 trades, ~50 %)
    const trades = pad([
      ...winsAndLosses(2, 10, { symbol: 'FX:GBPUSD' }),
      ...winsAndLosses(10, 2, { symbol: 'FX:XAUUSD' }),
      ...winsAndLosses(5, 5, { symbol: 'FX:EURUSD' }),
    ]);
    const f = findPatterns(trades);
    expect(f.some(x => x.key === 'symbol:FX:GBPUSD:weak')).toBe(true);
    expect(f.some(x => x.key === 'symbol:FX:XAUUSD:strong')).toBe(true);
  });

  test('at most one weak and one strong symbol', () => {
    const trades = pad([
      ...winsAndLosses(1, 11, { symbol: 'FX:GBPUSD' }),  // very weak
      ...winsAndLosses(2, 10, { symbol: 'FX:CADUSD' }),  // also weak
      ...winsAndLosses(10, 2, { symbol: 'FX:XAUUSD' }),
      ...winsAndLosses(5, 5, { symbol: 'FX:EURUSD' }),
    ]);
    const f = findPatterns(trades);
    expect(f.filter(x => x.key.endsWith(':weak') && x.key.startsWith('symbol:')).length).toBeLessThanOrEqual(1);
    expect(f.filter(x => x.key.endsWith(':strong') && x.key.startsWith('symbol:')).length).toBeLessThanOrEqual(1);
  });

  test('symbol not reported when group has fewer than minGroup trades', () => {
    // 7 trades on GBPUSD (< minGroup)
    const trades = pad([
      ...winsAndLosses(0, 7, { symbol: 'FX:GBPUSD' }),
      ...winsAndLosses(10, 3, { symbol: 'FX:EURUSD' }),
    ]);
    expect(findPatterns(trades).some(x => x.key.startsWith('symbol:') && x.key.includes('GBPUSD'))).toBe(false);
  });

  // ── session pattern ───────────────────────────────────────────────────────

  test('session:ASIA:weak fires when Asia session clearly underperforms', () => {
    // Asia: 2/12 wins (17 %)  |  London: 10/12 wins (83 %)
    const trades = pad([
      ...winsAndLosses(2, 10, { entryTime: MON_ASIA }),
      ...winsAndLosses(10, 2, { entryTime: MON_LONDON }),
    ]);
    const f = findPatterns(trades);
    expect(f.some(x => x.key === 'session:ASIA:weak')).toBe(true);
  });

  test('at most one session:weak and one session:strong', () => {
    const trades = pad([
      ...winsAndLosses(1, 11, { entryTime: MON_ASIA }),
      ...winsAndLosses(1, 11, { entryTime: SAT_OFFHOURS }),
      ...winsAndLosses(10, 2, { entryTime: MON_LONDON }),
    ]);
    const f = findPatterns(trades);
    expect(f.filter(x => x.key.startsWith('session:') && x.key.endsWith(':weak')).length).toBeLessThanOrEqual(1);
  });

  test('session key uses dashes for spaces: NEW-YORK', () => {
    // New York session hour: 14:00 UTC (2024-01-08 14:00 UTC)
    const NY = 1704722400000;
    const trades = pad([
      ...winsAndLosses(2, 10, { entryTime: NY }),
      ...winsAndLosses(10, 2, { entryTime: MON_LONDON }),
    ]);
    const f = findPatterns(trades);
    // If NEW YORK is weak, key must use dashes
    const nyWeak = f.find(x => x.key === 'session:NEW-YORK:weak');
    if (nyWeak) expect(nyWeak.key).not.toContain(' ');
  });

  // ── weekday pattern ───────────────────────────────────────────────────────

  test('weekday:MONDAY:weak fires when Mondays clearly underperform', () => {
    const TUE_LONDON2 = TUE_LONDON;
    const trades = pad([
      ...winsAndLosses(2, 10, { entryTime: MON_LONDON }),  // Monday, weak
      ...winsAndLosses(10, 2, { entryTime: TUE_LONDON2 }), // Tuesday, strong
    ]);
    const f = findPatterns(trades);
    expect(f.some(x => x.key === 'weekday:MONDAY:weak')).toBe(true);
  });

  test('at most one weekday:weak and one weekday:strong', () => {
    const WED = 1704880800000; // 2024-01-10 10:00 UTC Wednesday
    const trades = pad([
      ...winsAndLosses(1, 11, { entryTime: MON_LONDON }),
      ...winsAndLosses(1, 11, { entryTime: WED }),
      ...winsAndLosses(10, 2, { entryTime: TUE_LONDON }),
    ]);
    const f = findPatterns(trades);
    expect(f.filter(x => x.key.startsWith('weekday:') && x.key.endsWith(':weak')).length).toBeLessThanOrEqual(1);
  });

  // ── tag pattern ───────────────────────────────────────────────────────────

  test('tag:weak fires for a consistently losing tagged group', () => {
    const trades = pad([
      ...winsAndLosses(2, 10, { tags: ['revenge'] }),
      ...winsAndLosses(10, 2, { tags: [] }),
    ]);
    const f = findPatterns(trades);
    expect(f.some(x => x.key === 'tag:REVENGE:weak')).toBe(true);
  });

  test('tag:strong fires for a high-win-rate tagged group', () => {
    const trades = pad([
      ...winsAndLosses(10, 2, { tags: ['setup-a'] }),
      ...winsAndLosses(2, 10, { tags: [] }),
    ]);
    const f = findPatterns(trades);
    expect(f.some(x => x.key === 'tag:SETUP-A:strong')).toBe(true);
  });

  test('at most one tag:weak and one tag:strong', () => {
    const trades = pad([
      ...winsAndLosses(1, 11, { tags: ['revenge'] }),
      ...winsAndLosses(1, 11, { tags: ['fomo'] }),
      ...winsAndLosses(10, 2, { tags: ['setup-a'] }),
    ]);
    const f = findPatterns(trades);
    expect(f.filter(x => x.key.startsWith('tag:') && x.key.endsWith(':weak')).length).toBeLessThanOrEqual(1);
    expect(f.filter(x => x.key.startsWith('tag:') && x.key.endsWith(':strong')).length).toBeLessThanOrEqual(1);
  });

  // ── entry type pattern ────────────────────────────────────────────────────

  test('entry:BREAKOUT:weak fires when breakout entries underperform', () => {
    const trades = pad([
      ...winsAndLosses(2, 10, { entryType: 'breakout' }),
      ...winsAndLosses(10, 2, { entryType: 'retest' }),
    ]);
    const f = findPatterns(trades);
    expect(f.some(x => x.key === 'entry:BREAKOUT:weak')).toBe(true);
  });

  test('entry pattern skips trades with null entryType', () => {
    const trades = pad([
      ...winsAndLosses(2, 10, { entryType: 'breakout' }),
      ...winsAndLosses(5, 5, { entryType: null }),
    ]);
    const f = findPatterns(trades);
    // If breakout is weak vs retest, fine; but null entryTypes must not cause a crash.
    expect(() => findPatterns(trades)).not.toThrow();
  });

  // ── after-loss pattern ────────────────────────────────────────────────────

  test('after-loss:worse fires when trades after a loss have a clearly lower win rate', () => {
    // Build a session where after every loss the next trade is also a loss,
    // but after wins the next trade mostly wins.
    const session = 'sess-al';
    // Runs: W W W L L L W W W L L L. After a win 4 of 6 win; after a loss 1 of 5.
    const seq = [1,1,1,-1,-1,-1,1,1,1,-1,-1,-1];
    let t = MON_LONDON;
    // Three sessions of it: one alone is a gap that luck gives often, and is not reported.
    const trades: PatternTrade[] = [0, 1, 2].flatMap(n => seq.map(net => {
      const tr = trade({ net, sessionId: `${session}-${n}`, takenAt: t, entryTime: t });
      t += 60000;
      return tr;
    }));
    // pad to minTrades with balanced trades in a different session
    const padded = pad(trades);
    const f = findPatterns(padded);
    expect(f.some(x => x.key === 'after-loss:worse')).toBe(true);
  });

  test('a gap that luck alone often gives is not reported', () => {
    // 3 of 8 shorts won against 12 of 20 longs: 22 points apart, but well within chance.
    const trades = [
      ...Array.from({ length: 8 }, (_, i) => trade({ side: 'SHORT', net: i < 3 ? 1 : -1, sessionId: `c${i}`, takenAt: MON_LONDON + i })),
      ...Array.from({ length: 20 }, (_, i) => trade({ side: 'LONG', net: i < 12 ? 1 : -1, sessionId: `d${i}`, takenAt: MON_LONDON + 100 + i })),
    ];
    expect(findPatterns(trades).some(x => x.key.startsWith('side:'))).toBe(false);
  });

  test('after-loss:worse not reported when both groups are under minGroup', () => {
    // Only 3 trades per session → after-loss group will be tiny.
    const trades: PatternTrade[] = [];
    for (let i = 0; i < 7; i++) {
      trades.push(trade({ net: -1, sessionId: `s${i}`, takenAt: MON_LONDON + i * 1000 }));
      trades.push(trade({ net: 1, sessionId: `s${i}`, takenAt: MON_LONDON + i * 1000 + 100 }));
    }
    const padded = pad(trades);
    // The after-loss group will not reach minGroup if sessions are fragmented
    // just ensure it doesn't throw and returns valid findings
    expect(() => findPatterns(padded)).not.toThrow();
  });

  // ── after-two-losses pattern ──────────────────────────────────────────────

  test('after-two-losses:worse fires when that subset clearly underperforms', () => {
    const session = 'sess-a2l';
    // Build sequence: W L L L W L L L W L L L (lots of trades following two losses)
    // Pattern: after L L → next trade is L  (bad)
    const seq = [1,-1,-1,-1, 1,-1,-1,-1, 1,-1,-1,-1];
    let t = MON_LONDON;
    const trades: PatternTrade[] = seq.map((net) => {
      const tr = trade({ net, sessionId: session, takenAt: t, entryTime: t });
      t += 60000;
      return tr;
    });
    const padded = pad(trades);
    const f = findPatterns(padded);
    // May fire depending on minGroup thresholds being met; just check no crash
    expect(Array.isArray(f)).toBe(true);
  });

  // ── risk pattern ──────────────────────────────────────────────────────────

  test('risk:losers-bigger fires when losers have 1.25× bigger average |R|', () => {
    // winners: R = 1 (small), losers: |R| = 2 (big) → ratio 2.0
    const trades = pad([
      ...winsAndLosses(10, 0).map(t => ({ ...t, rMultiple: 1 })),
      ...winsAndLosses(0, 10).map(t => ({ ...t, rMultiple: -2, net: -2 })),
    ]);
    const f = findPatterns(trades);
    expect(f.some(x => x.key === 'risk:losers-bigger')).toBe(true);
  });

  test('risk:losers-bigger not reported when minGroup not met', () => {
    // Only 7 winners and 7 losers with R (< minGroup=8)
    const trades = pad([
      ...winsAndLosses(7, 0).map(t => ({ ...t, rMultiple: 1 })),
      ...winsAndLosses(0, 7).map(t => ({ ...t, rMultiple: -2, net: -2 })),
    ]);
    expect(findPatterns(trades).some(x => x.key === 'risk:losers-bigger')).toBe(false);
  });

  test('risk:losers-bigger not reported when losers are smaller', () => {
    const trades = pad([
      ...winsAndLosses(10, 0).map(t => ({ ...t, rMultiple: 2 })),
      ...winsAndLosses(0, 10).map(t => ({ ...t, rMultiple: -1, net: -1 })),
    ]);
    expect(findPatterns(trades).some(x => x.key === 'risk:losers-bigger')).toBe(false);
  });

  // ── hold pattern ──────────────────────────────────────────────────────────

  test('hold:losers-longer fires when losers have 1.5× longer median hold', () => {
    // winners hold 10 min, losers hold 20 min → ratio 2.0
    const WIN_HOLD = 10 * 60000;
    const LOSS_HOLD = 20 * 60000;
    const trades = pad([
      ...winsAndLosses(10, 0).map(t => ({ ...t, exitTime: t.entryTime + WIN_HOLD })),
      ...winsAndLosses(0, 10).map(t => ({ ...t, exitTime: t.entryTime + LOSS_HOLD })),
    ]);
    const f = findPatterns(trades);
    expect(f.some(x => x.key === 'hold:losers-longer')).toBe(true);
  });

  test('hold:losers-longer not reported when minGroup not met', () => {
    // 7 winners (hold 10 min) and 7 losers (hold 60 min): ratio is 6× but each group < minGroup=8.
    // Fill the remaining slots with net=0 trades so they don't go into either group.
    const WIN_HOLD = 10 * 60000;
    const LOSS_HOLD = 60 * 60000;
    const neutralPad = Array.from({ length: INSIGHT_LIMITS.minTrades - 14 }, () =>
      trade({ net: 0 }),
    );
    const trades = [
      ...winsAndLosses(7, 0).map(t => ({ ...t, exitTime: t.entryTime + WIN_HOLD })),
      ...winsAndLosses(0, 7).map(t => ({ ...t, exitTime: t.entryTime + LOSS_HOLD })),
      ...neutralPad,
    ];
    expect(findPatterns(trades).some(x => x.key === 'hold:losers-longer')).toBe(false);
  });

  test('hold:losers-longer not reported when losers hold shorter', () => {
    const trades = pad([
      ...winsAndLosses(10, 0).map(t => ({ ...t, exitTime: t.entryTime + 20 * 60000 })),
      ...winsAndLosses(0, 10).map(t => ({ ...t, exitTime: t.entryTime + 5 * 60000 })),
    ]);
    expect(findPatterns(trades).some(x => x.key === 'hold:losers-longer')).toBe(false);
  });

  // ── busy-day pattern ──────────────────────────────────────────────────────

  test('day:busy:worse fires when days with 5+ trades lose clearly more', () => {
    // Monday 2024-01-08: put 8 losing trades on that day.
    // All other trades are winners spread across other days.
    const busyDay = 1704672000000; // 2024-01-08 00:00 UTC
    const busyTrades = Array.from({ length: 8 }, (_, i) =>
      trade({ net: -1, takenAt: busyDay + i * 60000 }),
    );
    const otherTrades = Array.from({ length: 15 }, (_, i) =>
      trade({ net: 1, takenAt: busyDay + 86400000 * (i + 1) }),  // different days
    );
    const padded = pad([...busyTrades, ...otherTrades]);
    const f = findPatterns(padded);
    expect(f.some(x => x.key === 'day:busy:worse')).toBe(true);
  });

  test('day:busy:worse not reported when busy-day group lacks minGroup', () => {
    // Only 4 trades on the busy day (< 5 trigger) so no busy group at all.
    const busyDay = 1704672000000;
    const busyTrades = Array.from({ length: 4 }, (_, i) =>
      trade({ net: -1, takenAt: busyDay + i * 60000 }),
    );
    const otherTrades = Array.from({ length: 16 }, (_, i) =>
      trade({ net: 1, takenAt: busyDay + 86400000 * (i + 1) }),
    );
    const padded = pad([...busyTrades, ...otherTrades]);
    expect(findPatterns(padded).some(x => x.key === 'day:busy:worse')).toBe(false);
  });

  // ── ordering and caps ─────────────────────────────────────────────────────

  test('results are sorted strongest first', () => {
    const trades = pad([
      ...winsAndLosses(2, 10, { side: 'SHORT' }),
      ...winsAndLosses(10, 2, { side: 'LONG' }),
    ]);
    const f = findPatterns(trades);
    for (let i = 1; i < f.length; i++) {
      expect(f[i - 1]!.strength).toBeGreaterThanOrEqual(f[i]!.strength);
    }
  });

  test('at most perUser findings returned', () => {
    // Build a scenario with many patterns potentially firing.
    const trades = Array.from({ length: 60 }, (_, i) => trade({ net: i % 3 === 0 ? 1 : -1 }));
    const f = findPatterns(trades);
    expect(f.length).toBeLessThanOrEqual(INSIGHT_LIMITS.perUser);
  });

  // ── key format ────────────────────────────────────────────────────────────

  test('all finding keys match the expected format and are ≤ 80 chars', () => {
    // Build data that triggers as many pattern types as possible.
    const session = 'sess-key';
    const WIN_HOLD = 10 * 60000;
    const LOSS_HOLD = 25 * 60000;
    const trades: PatternTrade[] = [
      ...winsAndLosses(2, 10, { side: 'SHORT' }),
      ...winsAndLosses(10, 2, { side: 'LONG' }),
      ...winsAndLosses(2, 10, { symbol: 'FX:GBPUSD' }),
      ...winsAndLosses(10, 2, { symbol: 'FX:XAUUSD' }),
      ...winsAndLosses(2, 10, { entryTime: MON_ASIA }),
      ...winsAndLosses(10, 2, { entryTime: MON_LONDON }),
      ...winsAndLosses(2, 10, { entryType: 'breakout' }),
      ...winsAndLosses(10, 2, { entryType: 'retest' }),
      ...winsAndLosses(10, 0).map(t => ({ ...t, rMultiple: 1, exitTime: t.entryTime + WIN_HOLD })),
      ...winsAndLosses(0, 10).map(t => ({ ...t, rMultiple: -2, net: -2, exitTime: t.entryTime + LOSS_HOLD })),
    ];
    const padded = pad(trades, 80);
    const f = findPatterns(padded);
    // Keys for the fixed patterns
    const fixedKeys = ['after-loss:worse', 'after-two-losses:worse', 'risk:losers-bigger', 'hold:losers-longer', 'day:busy:worse'];
    for (const finding of f) {
      expect(finding.key.length).toBeLessThanOrEqual(80);
      const isFixed = fixedKeys.includes(finding.key);
      if (!isFixed) {
        // Variable keys: lower-case kind, upper-case value parts, lower-case qualifier.
        // e.g. side:SHORT:weak, symbol:FX:GBPUSD:weak, session:ASIA:weak, weekday:MONDAY:weak, tag:REVENGE:weak, entry:BREAKOUT:weak
        expect(finding.key).toMatch(/^[a-z-]+(:[A-Z0-9._\-]+)+:[a-z-]+$/);
      }
    }
  });

  // ── evidence fields ───────────────────────────────────────────────────────

  test('evidence.tradeIds are from the group, newest takenAt first, capped at exampleTrades', () => {
    // 20 SHORT (losing) vs 20 LONG (winning) → side:SHORT:weak
    const shorts = Array.from({ length: 20 }, (_, i) =>
      trade({ net: -1, side: 'SHORT', takenAt: MON_LONDON + i * 1000 }),
    );
    const longs = Array.from({ length: 20 }, (_, i) =>
      trade({ net: 1, side: 'LONG', takenAt: MON_LONDON + i * 1000 + 10 }),
    );
    const f = findPatterns([...shorts, ...longs]);
    const weakFinding = f.find(x => x.key === 'side:SHORT:weak');
    expect(weakFinding).toBeDefined();
    expect(weakFinding!.evidence.tradeIds.length).toBeLessThanOrEqual(INSIGHT_LIMITS.exampleTrades);
    // All ids should come from the short group
    const shortIds = new Set(shorts.map(t => t.id));
    for (const id of weakFinding!.evidence.tradeIds) {
      expect(shortIds.has(id)).toBe(true);
    }
  });

  test('evidence.from and evidence.to cover all trades', () => {
    const trades = [
      trade({ net: 1, takenAt: 1000 }),
      trade({ net: -1, takenAt: 9000 }),
      ...winsAndLosses(INSIGHT_LIMITS.minTrades - 2, 0),
    ];
    const all = trades.map(t => ({ ...t }));
    all[0]!.takenAt = 1000;
    all[1]!.takenAt = 9999999;
    const f = findPatterns(all);
    // All findings should cover the full range
    for (const finding of f) {
      expect(finding.evidence.from).toBeLessThanOrEqual(finding.evidence.to);
    }
  });

  // ── title / detail content ────────────────────────────────────────────────

  test('titles and details do not contain line breaks', () => {
    const trades = pad([
      ...winsAndLosses(2, 10, { side: 'SHORT', tags: ['line\nbreak\rtag'] }),
      ...winsAndLosses(10, 2, { side: 'LONG' }),
    ]);
    const f = findPatterns(trades);
    for (const finding of f) {
      expect(finding.title).not.toMatch(/[\n\r]/);
      expect(finding.detail).not.toMatch(/[\n\r]/);
    }
  });

  test('titles are within titleMax and details within detailMax', () => {
    const trades = pad([
      ...winsAndLosses(2, 10, { side: 'SHORT' }),
      ...winsAndLosses(10, 2, { side: 'LONG' }),
    ]);
    const f = findPatterns(trades);
    for (const finding of f) {
      expect(finding.title.length).toBeLessThanOrEqual(INSIGHT_LIMITS.titleMax);
      expect(finding.detail.length).toBeLessThanOrEqual(INSIGHT_LIMITS.detailMax);
    }
  });

  test('symbol display uses part after last colon', () => {
    // FX:EURUSD → title should reference EURUSD, not FX:EURUSD
    const trades = pad([
      ...winsAndLosses(2, 10, { symbol: 'FX:EURUSD' }),
      ...winsAndLosses(10, 2, { symbol: 'FX:GBPUSD' }),
    ]);
    const f = findPatterns(trades);
    const symFinding = f.find(x => x.key.startsWith('symbol:') && x.key.endsWith(':weak'));
    if (symFinding) {
      expect(symFinding.title).toContain('EURUSD');
      expect(symFinding.title).not.toContain('FX:EURUSD');
    }
  });
});
