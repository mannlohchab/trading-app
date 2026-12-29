// Patterns in a trader's own closed trades. Pure arithmetic over PatternTrade rows: no model, no I/O.
import { tradingSession } from '../../replay/domain/analytics';
import { INSIGHT_LIMITS, type Finding, type InsightEvidence, type PatternTrade } from './insights';

export type GroupStats = { key: string; trades: number; wins: number; winRate: number; net: number; avgR: number | null };

export type TradeStats = {
  trades: number;
  wins: number;
  /** 0..1; 0 when there are no trades. */
  winRate: number;
  net: number;
  /** Mean R of the trades sized by risk; null when none was. */
  avgR: number | null;
  /** takenAt of the oldest and newest trade; null when there are none. */
  from: number | null;
  to: number | null;
  /** Each most traded first. */
  sides: GroupStats[];
  symbols: GroupStats[];
  sessions: GroupStats[];
  weekdays: GroupStats[];
  tags: GroupStats[];
};

// ── small helpers ─────────────────────────────────────────────────────────────

const r2 = (n: number) => Math.round(n * 100) / 100;
const r4 = (n: number) => Math.round(n * 10000) / 10000;

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

function utcWeekday(ms: number): string {
  return WEEKDAY_NAMES[new Date(ms).getUTCDay()]!;
}

/** Mean of an array; null when empty. */
function mean(xs: number[]): number | null {
  return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null;
}

/** Median of an array (sorted copy); null when empty. */
function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 0 ? (s[mid - 1]! + s[mid]!) / 2 : s[mid]!;
}

/** Group trades by a string key-extractor. A trade can contribute to multiple keys (e.g. tags). */
function groupBy(trades: PatternTrade[], keyOf: (t: PatternTrade) => string[]): Map<string, PatternTrade[]> {
  const map = new Map<string, PatternTrade[]>();
  for (const t of trades) {
    for (const k of keyOf(t)) {
      const bucket = map.get(k);
      if (bucket) bucket.push(t);
      else map.set(k, [t]);
    }
  }
  return map;
}

/** Build a GroupStats for a bucket; avgR is mean of non-null rMultiple, null when none. */
function groupStats(key: string, bucket: PatternTrade[]): GroupStats {
  const wins = bucket.filter(t => t.net > 0).length;
  const rs = bucket.map(t => t.rMultiple).filter((r): r is number => r !== null);
  return {
    key,
    trades: bucket.length,
    wins,
    winRate: r4(wins / bucket.length),
    net: r2(bucket.reduce((s, t) => s + t.net, 0)),
    avgR: rs.length ? r2(rs.reduce((s, r) => s + r, 0) / rs.length) : null,
  };
}

/** Sort GroupStats rows by trade count desc; ties broken alphabetically by key. */
function sortGroups(rows: GroupStats[]): GroupStats[] {
  return rows.sort((a, b) => b.trades - a.trades || a.key.localeCompare(b.key));
}

/** Strip characters that could look like markup or inject line breaks. */
function sanitise(s: string): string {
  return s.replace(/[<>`\n\r]/g, '');
}

/** The trades not in `group`. A set, not includes(): a user with thousands of trades and many tags would wait. */
function outsideOf(all: PatternTrade[], group: PatternTrade[]): PatternTrade[] {
  const inside = new Set(group);
  return all.filter(t => !inside.has(t));
}

/**
 * How many standard errors apart two win rates are (pooled two-proportion z). The second group is
 * taken as the rest of the trades, which is exact for most patterns and close for the others.
 */
function zScore(f: Finding): number | null {
  const { winRate: a, baselineWinRate: b, sample: n1, trades } = f.evidence;
  if (a === undefined || b === undefined) return null;
  const n2 = Math.max(INSIGHT_LIMITS.minGroup, trades - n1);
  const pooled = (a * n1 + b * n2) / (n1 + n2);
  const error = Math.sqrt(pooled * (1 - pooled) * (1 / n1 + 1 / n2));
  return error > 0 ? Math.abs(a - b) / error : null;
}
/** Below this a gap in win rates is what luck alone gives about one time in ten. */
const MIN_Z = 1.65;

/** Win rate difference in percentage points (absolute). */
const WR_THRESHOLD = 0.15;

// ── tradeStats ─────────────────────────────────────────────────────────────────

/** Totals and breakdowns of the trades given. */
export function tradeStats(trades: PatternTrade[]): TradeStats {
  if (!trades.length) {
    return {
      trades: 0, wins: 0, winRate: 0, net: 0, avgR: null,
      from: null, to: null,
      sides: [], symbols: [], sessions: [], weekdays: [], tags: [],
    };
  }

  const wins = trades.filter(t => t.net > 0).length;
  const rs = trades.map(t => t.rMultiple).filter((r): r is number => r !== null);
  const takenAts = trades.map(t => t.takenAt);

  const makeBreakdown = (keyOf: (t: PatternTrade) => string[]) => {
    const groups = groupBy(trades, keyOf);
    return sortGroups([...groups].map(([k, bucket]) => groupStats(k, bucket)));
  };

  return {
    trades: trades.length,
    wins,
    winRate: r4(wins / trades.length),
    net: r2(trades.reduce((s, t) => s + t.net, 0)),
    avgR: rs.length ? r2(rs.reduce((s, r) => s + r, 0) / rs.length) : null,
    from: Math.min(...takenAts),
    to: Math.max(...takenAts),
    sides: makeBreakdown(t => [t.side]),
    symbols: makeBreakdown(t => [t.symbol]),
    sessions: makeBreakdown(t => [tradingSession(t.entryTime)]),
    weekdays: makeBreakdown(t => [utcWeekday(t.entryTime)]),
    tags: makeBreakdown(t => t.tags),
  };
}

// ── finding helpers ────────────────────────────────────────────────────────────

/** takenAt range from a full trade list. */
function range(all: PatternTrade[]): { from: number; to: number } {
  const ts = all.map(t => t.takenAt);
  return { from: Math.min(...ts), to: Math.max(...ts) };
}

/** Up to exampleTrades ids, newest takenAt first. */
function exampleIds(bucket: PatternTrade[]): string[] {
  return [...bucket].sort((a, b) => b.takenAt - a.takenAt).slice(0, INSIGHT_LIMITS.exampleTrades).map(t => t.id);
}

/** Win rate of a bucket. */
function wr(bucket: PatternTrade[]): number {
  if (!bucket.length) return 0;
  return bucket.filter(t => t.net > 0).length / bucket.length;
}

/** avg R of a bucket (null when none have R). */
function avgR(bucket: PatternTrade[]): number | null {
  const rs = bucket.map(t => t.rMultiple).filter((r): r is number => r !== null);
  return rs.length ? rs.reduce((s, r) => s + r, 0) / rs.length : null;
}

/** Format a win rate as percent with 0 decimal places. */
function pct(r: number): string {
  return `${Math.round(r * 100)}%`;
}

// Strength is consistent across all patterns:
//   - for win-rate patterns: |ΔwinRate| * sqrt(sample)   (both numbers in 0..1 range × count)
//   - for ratio patterns:    (ratio - 1) * sqrt(sample)  scaled by 0.3 so they sit in a comparable range
// The scale factor means a 1.5× ratio with 10 samples ≈ 0.15 * sqrt(10) ≈ 0.47 which is similar
// to a 15pp win-rate difference (0.15 * sqrt(10) ≈ 0.47). That keeps ordering sensible.
const RATIO_SCALE = 0.3;

function wrStrength(diff: number, sample: number): number {
  return Math.abs(diff) * Math.sqrt(sample);
}

function ratioStrength(ratio: number, sample: number): number {
  return (ratio - 1) * RATIO_SCALE * Math.sqrt(sample);
}

/** Build the InsightEvidence for a win-rate finding. */
function wrEvidence(all: PatternTrade[], group: PatternTrade[]): InsightEvidence {
  const baseline = outsideOf(all, group);
  return {
    trades: all.length,
    sample: group.length,
    winRate: r4(wr(group)),
    baselineWinRate: r4(wr(baseline)),
    avgR: avgR(group) !== null ? r2(avgR(group)!) : null,
    baselineAvgR: avgR(baseline) !== null ? r2(avgR(baseline)!) : null,
    net: r2(group.reduce((s, t) => s + t.net, 0)),
    tradeIds: exampleIds(group),
    ...range(all),
  };
}

/** Append avg R numbers to a detail string when both groups have R. */
function appendR(base: string, groupR: number | null, blineR: number | null): string {
  if (groupR !== null && blineR !== null) {
    return `${base} Average R in group: ${r2(groupR)}; outside: ${r2(blineR)}.`;
  }
  return base;
}

// ── pattern builders ───────────────────────────────────────────────────────────

/** side:LONG|SHORT:weak */
function checkSide(trades: PatternTrade[]): Finding | null {
  const longs = trades.filter(t => t.side === 'LONG');
  const shorts = trades.filter(t => t.side === 'SHORT');
  if (longs.length < INSIGHT_LIMITS.minGroup || shorts.length < INSIGHT_LIMITS.minGroup) return null;
  const diff = wr(longs) - wr(shorts);
  if (Math.abs(diff) < WR_THRESHOLD) return null;
  // The weaker side is the one with the lower win rate.
  const weak = diff < 0 ? 'LONG' : 'SHORT';
  const strong = diff < 0 ? 'SHORT' : 'LONG';
  const weakGroup = weak === 'LONG' ? longs : shorts;
  const strongGroup = weak === 'LONG' ? shorts : longs;
  const title = `Your ${weak.toLowerCase()}s lose more often than your ${strong.toLowerCase()}s`;
  const detail = appendR(
    `${weak[0]!}${weak.slice(1).toLowerCase()}s: ${weakGroup.filter(t => t.net > 0).length} of ${weakGroup.length} won (${pct(wr(weakGroup))}). ${strong[0]!}${strong.slice(1).toLowerCase()}s: ${strongGroup.filter(t => t.net > 0).length} of ${strongGroup.length} won (${pct(wr(strongGroup))}).`,
    avgR(weakGroup), avgR(strongGroup),
  );
  return {
    key: `side:${weak}:weak`,
    title: title.slice(0, INSIGHT_LIMITS.titleMax),
    detail: detail.slice(0, INSIGHT_LIMITS.detailMax),
    evidence: wrEvidence(trades, weakGroup),
    strength: wrStrength(Math.abs(diff), weakGroup.length),
  };
}

/** Returns up to one weak and one strong symbol finding. */
function checkSymbols(trades: PatternTrade[]): Finding[] {
  const groups = groupBy(trades, t => [t.symbol]);
  const findings: Finding[] = [];
  let bestWeak: { diff: number; group: PatternTrade[]; sym: string } | null = null;
  let bestStrong: { diff: number; group: PatternTrade[]; sym: string } | null = null;

  for (const [sym, group] of groups) {
    if (group.length < INSIGHT_LIMITS.minGroup) continue;
    const outside = trades.filter(t => t.symbol !== sym);
    if (outside.length < INSIGHT_LIMITS.minGroup) continue;
    const diff = wr(group) - wr(outside);
    if (diff < -WR_THRESHOLD) {
      if (!bestWeak || diff < bestWeak.diff) bestWeak = { diff, group, sym };
    } else if (diff > WR_THRESHOLD) {
      if (!bestStrong || diff > bestStrong.diff) bestStrong = { diff, group, sym };
    }
  }

  for (const side of ['weak', 'strong'] as const) {
    const best = side === 'weak' ? bestWeak : bestStrong;
    if (!best) continue;
    const { group, sym, diff } = best;
    const outside = trades.filter(t => t.symbol !== sym);
    // Show only the ticker portion (after last colon) in user-facing text.
    const label = sanitise(sym.includes(':') ? sym.slice(sym.lastIndexOf(':') + 1) : sym);
    const title = side === 'weak'
      ? `Your ${label} trades lose more often than your other trades`
      : `Your ${label} trades win more often than your other trades`;
    const detail = appendR(
      `${label}: ${group.filter(t => t.net > 0).length} of ${group.length} won (${pct(wr(group))}). Others: ${outside.filter(t => t.net > 0).length} of ${outside.length} won (${pct(wr(outside))}).`,
      avgR(group), avgR(outside),
    );
    // Key uses the raw symbol uppercased (spaces → dash, capped at 80 chars total)
    const symKey = sym.toUpperCase().replace(/\s+/g, '-');
    const rawKey = `symbol:${symKey}:${side}`;
    const key = rawKey.length > 80 ? rawKey.slice(0, 77) + '...' : rawKey;
    findings.push({
      key,
      title: title.slice(0, INSIGHT_LIMITS.titleMax),
      detail: detail.slice(0, INSIGHT_LIMITS.detailMax),
      evidence: wrEvidence(trades, group),
      strength: wrStrength(Math.abs(diff), group.length),
    });
  }
  return findings;
}

/** Session / weekday / tag: returns up to one weak and one strong. */
function checkGroups(
  trades: PatternTrade[],
  keyOf: (t: PatternTrade) => string[],
  kind: string,
  makeTitle: (label: string, side: 'weak' | 'strong') => string,
  /** Transform the key value (e.g. spaces → dashes) for the finding key. */
  keyValue: (raw: string) => string,
): Finding[] {
  const groups = groupBy(trades, keyOf);
  const findings: Finding[] = [];
  let bestWeak: { diff: number; group: PatternTrade[]; label: string } | null = null;
  let bestStrong: { diff: number; group: PatternTrade[]; label: string } | null = null;

  for (const [label, group] of groups) {
    if (group.length < INSIGHT_LIMITS.minGroup) continue;
    const outside = outsideOf(trades, group);
    if (outside.length < INSIGHT_LIMITS.minGroup) continue;
    const diff = wr(group) - wr(outside);
    if (diff < -WR_THRESHOLD) {
      if (!bestWeak || diff < bestWeak.diff) bestWeak = { diff, group, label };
    } else if (diff > WR_THRESHOLD) {
      if (!bestStrong || diff > bestStrong.diff) bestStrong = { diff, group, label };
    }
  }

  for (const side of ['weak', 'strong'] as const) {
    const best = side === 'weak' ? bestWeak : bestStrong;
    if (!best) continue;
    const { group, label, diff } = best;
    const outside = outsideOf(trades, group);
    const displayLabel = sanitise(label);
    const title = makeTitle(displayLabel, side);
    const detail = appendR(
      `${displayLabel}: ${group.filter(t => t.net > 0).length} of ${group.length} won (${pct(wr(group))}). Others: ${outside.filter(t => t.net > 0).length} of ${outside.length} won (${pct(wr(outside))}).`,
      avgR(group), avgR(outside),
    );
    const kv = keyValue(label);
    const rawKey = `${kind}:${kv}:${side}`;
    const key = rawKey.length > 80 ? rawKey.slice(0, 77) + '...' : rawKey;
    findings.push({
      key,
      title: title.slice(0, INSIGHT_LIMITS.titleMax),
      detail: detail.slice(0, INSIGHT_LIMITS.detailMax),
      evidence: wrEvidence(trades, group),
      strength: wrStrength(Math.abs(diff), group.length),
    });
  }
  return findings;
}

/** entry:<TYPE>:weak — only one finding (the weakest entry type vs all other trades). */
function checkEntryType(trades: PatternTrade[]): Finding | null {
  const withEntry = trades.filter(t => t.entryType !== null);
  if (!withEntry.length) return null;
  const groups = groupBy(withEntry, t => [t.entryType!]);
  let best: { diff: number; group: PatternTrade[]; label: string } | null = null;

  for (const [label, group] of groups) {
    if (group.length < INSIGHT_LIMITS.minGroup) continue;
    // Baseline: all trades with an entryType that are outside this group.
    const outside = withEntry.filter(t => t.entryType !== label);
    if (outside.length < INSIGHT_LIMITS.minGroup) continue;
    const diff = wr(group) - wr(outside);
    if (diff < -WR_THRESHOLD) {
      if (!best || diff < best.diff) best = { diff, group, label };
    }
  }

  if (!best) return null;
  const { group, label, diff } = best;
  const outside = withEntry.filter(t => t.entryType !== label);
  const displayLabel = sanitise(label);
  const kv = label.toUpperCase().replace(/\s+/g, '-');
  const rawKey = `entry:${kv}:weak`;
  const key = rawKey.length > 80 ? rawKey.slice(0, 77) + '...' : rawKey;
  const title = `Your ${displayLabel} entries lose more often than your other entries`;
  const detail = appendR(
    `${displayLabel}: ${group.filter(t => t.net > 0).length} of ${group.length} won (${pct(wr(group))}). Others: ${outside.filter(t => t.net > 0).length} of ${outside.length} won (${pct(wr(outside))}).`,
    avgR(group), avgR(outside),
  );
  return {
    key,
    title: title.slice(0, INSIGHT_LIMITS.titleMax),
    detail: detail.slice(0, INSIGHT_LIMITS.detailMax),
    evidence: wrEvidence(withEntry, group),
    strength: wrStrength(Math.abs(diff), group.length),
  };
}

/** after-loss:worse — within each session ordered by takenAt then id, compare trades after a loss vs after a win. */
function checkAfterLoss(trades: PatternTrade[]): Finding | null {
  const afterLoss: PatternTrade[] = [];
  const afterWin: PatternTrade[] = [];

  // Group by sessionId, then order within each session.
  const sessions = groupBy(trades, t => [t.sessionId]);
  for (const bucket of sessions.values()) {
    const ordered = [...bucket].sort((a, b) => a.takenAt - b.takenAt || a.id.localeCompare(b.id));
    for (let i = 1; i < ordered.length; i++) {
      const prev = ordered[i - 1]!;
      const curr = ordered[i]!;
      if (prev.net < 0) afterLoss.push(curr);
      else if (prev.net > 0) afterWin.push(curr);
    }
  }

  if (afterLoss.length < INSIGHT_LIMITS.minGroup || afterWin.length < INSIGHT_LIMITS.minGroup) return null;
  const diff = wr(afterLoss) - wr(afterWin);
  if (diff >= -WR_THRESHOLD) return null;

  const title = 'You trade worse right after a loss';
  const detail = appendR(
    `After a loss: ${afterLoss.filter(t => t.net > 0).length} of ${afterLoss.length} won (${pct(wr(afterLoss))}). After a win: ${afterWin.filter(t => t.net > 0).length} of ${afterWin.length} won (${pct(wr(afterWin))}).`,
    avgR(afterLoss), avgR(afterWin),
  );
  return {
    key: 'after-loss:worse',
    title: title.slice(0, INSIGHT_LIMITS.titleMax),
    detail: detail.slice(0, INSIGHT_LIMITS.detailMax),
    evidence: {
      trades: trades.length,
      sample: afterLoss.length,
      winRate: r4(wr(afterLoss)),
      baselineWinRate: r4(wr(afterWin)),
      avgR: avgR(afterLoss) !== null ? r2(avgR(afterLoss)!) : null,
      baselineAvgR: avgR(afterWin) !== null ? r2(avgR(afterWin)!) : null,
      net: r2(afterLoss.reduce((s, t) => s + t.net, 0)),
      tradeIds: exampleIds(afterLoss),
      ...range(trades),
    },
    strength: wrStrength(Math.abs(diff), afterLoss.length),
  };
}

/** after-two-losses:worse — trades after two consecutive losses in the same session vs all other trades that have a predecessor. */
function checkAfterTwoLosses(trades: PatternTrade[]): Finding | null {
  const afterTwoLosses: PatternTrade[] = [];
  const others: PatternTrade[] = [];

  const sessions = groupBy(trades, t => [t.sessionId]);
  for (const bucket of sessions.values()) {
    const ordered = [...bucket].sort((a, b) => a.takenAt - b.takenAt || a.id.localeCompare(b.id));
    for (let i = 1; i < ordered.length; i++) {
      const prev = ordered[i - 1]!;
      const curr = ordered[i]!;
      const prevPrev = i >= 2 ? ordered[i - 2] : undefined;
      if (prev.net < 0 && prevPrev && prevPrev.net < 0) {
        afterTwoLosses.push(curr);
      } else {
        others.push(curr);
      }
    }
  }

  if (afterTwoLosses.length < INSIGHT_LIMITS.minGroup || others.length < INSIGHT_LIMITS.minGroup) return null;
  const diff = wr(afterTwoLosses) - wr(others);
  if (diff >= -WR_THRESHOLD) return null;

  const title = 'You trade worse after two losses in a row';
  const detail = appendR(
    `After two losses: ${afterTwoLosses.filter(t => t.net > 0).length} of ${afterTwoLosses.length} won (${pct(wr(afterTwoLosses))}). Other trades: ${others.filter(t => t.net > 0).length} of ${others.length} won (${pct(wr(others))}).`,
    avgR(afterTwoLosses), avgR(others),
  );
  return {
    key: 'after-two-losses:worse',
    title: title.slice(0, INSIGHT_LIMITS.titleMax),
    detail: detail.slice(0, INSIGHT_LIMITS.detailMax),
    evidence: {
      trades: trades.length,
      sample: afterTwoLosses.length,
      winRate: r4(wr(afterTwoLosses)),
      baselineWinRate: r4(wr(others)),
      avgR: avgR(afterTwoLosses) !== null ? r2(avgR(afterTwoLosses)!) : null,
      baselineAvgR: avgR(others) !== null ? r2(avgR(others)!) : null,
      net: r2(afterTwoLosses.reduce((s, t) => s + t.net, 0)),
      tradeIds: exampleIds(afterTwoLosses),
      ...range(trades),
    },
    strength: wrStrength(Math.abs(diff), afterTwoLosses.length),
  };
}

/** risk:losers-bigger — losers' avg |R| ≥ 1.25× winners' avg R. */
function checkRiskLosersBigger(trades: PatternTrade[]): Finding | null {
  const winners = trades.filter(t => t.net > 0 && t.rMultiple !== null);
  const losers = trades.filter(t => t.net <= 0 && t.rMultiple !== null);
  if (winners.length < INSIGHT_LIMITS.minGroup || losers.length < INSIGHT_LIMITS.minGroup) return null;

  const avgWinR = mean(winners.map(t => t.rMultiple!))!;
  const avgLossR = mean(losers.map(t => Math.abs(t.rMultiple!)))!;
  if (avgWinR <= 0 || avgLossR / avgWinR < 1.25) return null;

  const ratio = avgLossR / avgWinR;
  const title = 'Your losing trades are bigger than your winning ones';
  const detail = `Average R on winners: ${r2(avgWinR)}. Average |R| on losers: ${r2(avgLossR)} (${r2(ratio)}× bigger). Winners: ${winners.length}, Losers: ${losers.length}.`;
  return {
    key: 'risk:losers-bigger',
    title: title.slice(0, INSIGHT_LIMITS.titleMax),
    detail: detail.slice(0, INSIGHT_LIMITS.detailMax),
    evidence: {
      trades: winners.length + losers.length,
      sample: losers.length,
      avgR: r2(avgLossR),
      baselineAvgR: r2(avgWinR),
      net: r2(losers.reduce((s, t) => s + t.net, 0)),
      tradeIds: exampleIds(losers),
      ...range(trades),
    },
    strength: ratioStrength(ratio, losers.length),
  };
}

/** hold:losers-longer — median hold time of losers ≥ 1.5× winners'. */
function checkHoldLosersLonger(trades: PatternTrade[]): Finding | null {
  const winners = trades.filter(t => t.net > 0);
  // Strict losers (net < 0); breakeven trades are excluded from both groups.
  const losers = trades.filter(t => t.net < 0);
  if (winners.length < INSIGHT_LIMITS.minGroup || losers.length < INSIGHT_LIMITS.minGroup) return null;

  const holdMs = (t: PatternTrade) => t.exitTime - t.entryTime;
  const medWin = median(winners.map(holdMs))!;
  const medLoss = median(losers.map(holdMs))!;
  if (medWin <= 0 || medLoss / medWin < 1.5) return null;

  const ratio = medLoss / medWin;
  const mins = (ms: number) => Math.round(ms / 60000);
  const title = 'You hold losing trades longer than winning ones';
  const detail = `Median hold for winners: ${mins(medWin)} min. Median hold for losers: ${mins(medLoss)} min (${r2(ratio)}× longer). Winners: ${winners.length}, Losers: ${losers.length}.`;
  return {
    key: 'hold:losers-longer',
    title: title.slice(0, INSIGHT_LIMITS.titleMax),
    detail: detail.slice(0, INSIGHT_LIMITS.detailMax),
    evidence: {
      trades: trades.length,
      sample: losers.length,
      net: r2(losers.reduce((s, t) => s + t.net, 0)),
      tradeIds: exampleIds(losers),
      ...range(trades),
    },
    strength: ratioStrength(ratio, losers.length),
  };
}

/** day:busy:worse — days with ≥ 5 trades win clearly less than other days. */
function checkBusyDays(trades: PatternTrade[]): Finding | null {
  // Group by UTC date of takenAt.
  const byDay = new Map<string, PatternTrade[]>();
  for (const t of trades) {
    const date = new Date(t.takenAt).toISOString().slice(0, 10);
    const bucket = byDay.get(date);
    if (bucket) bucket.push(t);
    else byDay.set(date, [t]);
  }

  const busy: PatternTrade[] = [];
  const other: PatternTrade[] = [];
  for (const [, bucket] of byDay) {
    if (bucket.length >= 5) busy.push(...bucket);
    else other.push(...bucket);
  }

  if (busy.length < INSIGHT_LIMITS.minGroup || other.length < INSIGHT_LIMITS.minGroup) return null;
  const diff = wr(busy) - wr(other);
  if (diff >= -WR_THRESHOLD) return null;

  const title = 'Your busiest trading days have a lower win rate';
  const detail = appendR(
    `Days with 5+ trades: ${busy.filter(t => t.net > 0).length} of ${busy.length} won (${pct(wr(busy))}). Other days: ${other.filter(t => t.net > 0).length} of ${other.length} won (${pct(wr(other))}).`,
    avgR(busy), avgR(other),
  );
  return {
    key: 'day:busy:worse',
    title: title.slice(0, INSIGHT_LIMITS.titleMax),
    detail: detail.slice(0, INSIGHT_LIMITS.detailMax),
    evidence: {
      trades: trades.length,
      sample: busy.length,
      winRate: r4(wr(busy)),
      baselineWinRate: r4(wr(other)),
      avgR: avgR(busy) !== null ? r2(avgR(busy)!) : null,
      baselineAvgR: avgR(other) !== null ? r2(avgR(other)!) : null,
      net: r2(busy.reduce((s, t) => s + t.net, 0)),
      tradeIds: exampleIds(busy),
      ...range(trades),
    },
    strength: wrStrength(Math.abs(diff), busy.length),
  };
}

// ── findPatterns ───────────────────────────────────────────────────────────────

/** What stands out in the trades, strongest first, at most INSIGHT_LIMITS.perUser. Empty under INSIGHT_LIMITS.minTrades. */
export function findPatterns(trades: PatternTrade[]): Finding[] {
  if (trades.length < INSIGHT_LIMITS.minTrades) return [];

  const candidates: Finding[] = [];

  const add = (f: Finding | null) => { if (f) candidates.push(f); };
  const addAll = (fs: Finding[]) => candidates.push(...fs);

  add(checkSide(trades));
  addAll(checkSymbols(trades));
  addAll(
    checkGroups(
      trades,
      t => [tradingSession(t.entryTime)],
      'session',
      (label, side) => side === 'weak'
        ? `You trade worse during ${label}`
        : `You trade better during ${label}`,
      raw => raw.toUpperCase().replace(/\s+/g, '-'),
    ),
  );
  addAll(
    checkGroups(
      trades,
      t => [utcWeekday(t.entryTime)],
      'weekday',
      (label, side) => side === 'weak'
        ? `You trade worse on ${label}s`
        : `You trade better on ${label}s`,
      raw => raw.toUpperCase(),
    ),
  );
  addAll(
    checkGroups(
      trades,
      t => t.tags,
      'tag',
      (label, side) => side === 'weak'
        ? `Your ${sanitise(label)} trades lose more often than your other trades`
        : `Your ${sanitise(label)} trades win more often than your other trades`,
      raw => sanitise(raw).toUpperCase().replace(/\s+/g, '-'),
    ),
  );
  add(checkEntryType(trades));
  add(checkAfterLoss(trades));
  add(checkAfterTwoLosses(trades));
  add(checkRiskLosersBigger(trades));
  add(checkHoldLosersLonger(trades));
  add(checkBusyDays(trades));

  // A 15-point gap on eight trades is often luck: a false "habit" costs the trader's trust in
  // every other one, so win-rate findings must also clear a chance test. Ratio findings have none.
  const real = candidates.filter(f => { const z = zScore(f); return z === null || z >= MIN_Z; });
  // Strongest first (ties by key, so the order never depends on the input order), then the cap.
  return real.sort((a, b) => b.strength - a.strength || a.key.localeCompare(b.key)).slice(0, INSIGHT_LIMITS.perUser);
}
