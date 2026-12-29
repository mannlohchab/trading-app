// What the app noticed in the user's own trades. Pure types and limits; the maths is in
// domain/trading-patterns. A finding is computed from replay trades, never written by a model, and
// carries the numbers it rests on. Stored findings are insights: the user confirms or dismisses each.

export const INSIGHT_STATUSES = ['NEW', 'CONFIRMED', 'DISMISSED'] as const;
export type InsightStatus = (typeof INSIGHT_STATUSES)[number];

export const INSIGHT_LIMITS = {
  /** Fewer closed trades than this say nothing about how someone trades: no findings at all. */
  minTrades: 20,
  /** A group (shorts, one pair, one weekday…) smaller than this is never called a pattern. */
  minGroup: 8,
  /** Findings kept per user, strongest first. */
  perUser: 12,
  /** Insights placed in one prompt. */
  promptMax: 5,
  titleMax: 120,
  detailMax: 600,
  /** Trade ids kept as examples in the evidence. */
  exampleTrades: 10,
} as const;

/** One closed replay trade, as the pattern maths needs it. Times are Unix milliseconds (UTC). */
export type PatternTrade = {
  id: string;
  sessionId: string;
  /** The name the user gave the replay session; for reviewing one session by name. */
  sessionName?: string;
  /** e.g. "FX:EURUSD"; show the part after the last colon. */
  symbol: string;
  side: 'LONG' | 'SHORT';
  /** Chart time of the entry and the exit (the replayed market's clock). */
  entryTime: number;
  exitTime: number;
  net: number;
  /** Null when the trade was not sized by risk. */
  rMultiple: number | null;
  tags: string[];
  entryType: string | null;
  /** Real time the trade was taken; orders trades that come from several sessions. */
  takenAt: number;
};

export type InsightEvidence = {
  /** Trades the finding looked at, and the ones inside the group it is about. */
  trades: number;
  sample: number;
  /** 0..1. */
  winRate?: number;
  baselineWinRate?: number;
  avgR?: number | null;
  baselineAvgR?: number | null;
  net?: number;
  /** Up to INSIGHT_LIMITS.exampleTrades ids of trades in the group, newest first. */
  tradeIds: string[];
  /** takenAt of the oldest and newest trade looked at. */
  from: number;
  to: number;
};

export type Finding = {
  /** Stable name of the pattern, e.g. "side:SHORT:weak" or "after-loss:rushed". Lower-case kind, upper-case values. */
  key: string;
  /** One plain sentence a trader reads at a glance: "Your shorts lose more often than your longs". */
  title: string;
  /** The numbers, in plain words, with sample sizes. No advice, no certainty beyond the sample. */
  detail: string;
  evidence: InsightEvidence;
  /** How strong the pattern is, for ordering; higher first. */
  strength: number;
};

export type Insight = Omit<Finding, 'strength'> & { id: string; status: InsightStatus; createdAt: Date; updatedAt: Date };

const oneLine = (s: string) => s.replace(/[\r\n\t]+/g, ' ').replace(/[<>`]/g, '').replace(/\s+/g, ' ').trim();

/**
 * Insights as lines of the turn context: confirmed ones first, then the ones the user has not
 * answered yet. Dismissed ones never reach the model. Titles and details come from the app's own
 * arithmetic, but pair names and tags inside them are user data, so each row is flattened.
 */
export function renderInsights(insights: Insight[]): string[] {
  const shown = insights.filter(i => i.status !== 'DISMISSED').slice(0, INSIGHT_LIMITS.promptMax);
  if (!shown.length) return [];
  const lines = ['- What the app noticed in their replay practice trades (simulated, from the numbers; ids are for set_insight_status):'];
  for (const i of shown) {
    lines.push(`  - [${i.id}] ${i.status === 'CONFIRMED' ? 'They agreed' : 'Not confirmed yet'}: ${oneLine(i.title)}. ${oneLine(i.detail)}`);
  }
  return lines;
}
