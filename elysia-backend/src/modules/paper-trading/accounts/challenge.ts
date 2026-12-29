// Prop firm challenge rules. Pure: what an account's challenge should become at a given equity.
import type { PaperChallenge } from '../../../db/schema/paper-trading/paper-accounts';
import { dec, type Decimal } from '../../backtesting';
import { nextNewYorkClose } from '../execution/new-york-close';

export type ChallengeRules = Pick<PaperChallenge, 'profitTargetPct' | 'maxDailyLossPct' | 'maxTotalLossPct' | 'dailyLimitAction'>;

export const startChallenge = (rules: ChallengeRules, initialBalance: Decimal, now: number): PaperChallenge =>
  ({
    ...rules, status: 'ACTIVE', dayEnd: nextNewYorkClose(now), dayStartEquity: initialBalance,
    record: { peakBalance: initialBalance, peakEquity: initialBalance, dayWorstLoss: '0', worstDailyLoss: '0' },
  });

const higher = (a: Decimal | undefined, b: Decimal) => (a === undefined || dec.cmp(b, a) > 0 ? b : a);

/** `c` with what this look adds to its highest and worst figures; `c` itself when it adds nothing. */
function recorded(c: PaperChallenge, cash: Decimal, equity: Decimal, newDay: boolean): PaperChallenge {
  const old = c.record;
  const lost = dec.sub(c.dayStartEquity, equity);
  const loss = dec.cmp(lost, '0') > 0 ? lost : dec.from('0');
  const record = {
    peakBalance: higher(old?.peakBalance, cash),
    peakEquity: higher(old?.peakEquity, equity),
    dayWorstLoss: higher(newDay ? undefined : old?.dayWorstLoss, loss),
    worstDailyLoss: higher(old?.worstDailyLoss, loss),
  };
  const same = old && (Object.keys(record) as (keyof typeof record)[]).every(k => dec.cmp(record[k], old[k]) === 0);
  return same ? c : { ...c, record };
}

/** The daily limit was hit today and new trades are stopped. */
export const isPaused = (c: PaperChallenge, now: number) => c.status === 'ACTIVE' && c.pausedUntil !== undefined && now < c.pausedUntil;

const share = (amount: Decimal, pct: number) => dec.div(dec.mul(amount, String(pct)), '100');

/** The money amounts behind the percentages. Loss limits are shares of the starting balance. */
export function challengeLevels(c: PaperChallenge, initialBalance: Decimal) {
  return {
    targetBalance: dec.add(initialBalance, share(initialBalance, c.profitTargetPct)),
    maxLossEquity: dec.sub(initialBalance, share(initialBalance, c.maxTotalLossPct)),
    dailyLossEquity: dec.sub(c.dayStartEquity, share(initialBalance, c.maxDailyLossPct)),
  };
}

/**
 * The challenge after seeing `equity`. A loss limit counts open positions; the profit target counts
 * only banked profit, so it needs every position closed. A new trading day starts at its first look.
 */
export function judge(c: PaperChallenge, account: { initialBalance: Decimal; cash: Decimal; equity: Decimal; openPositions: number }, now: number): PaperChallenge {
  if (c.status !== 'ACTIVE') return c;
  const newDay = now >= c.dayEnd;
  const { pausedUntil: _, ...resumed } = c;
  const day = recorded(newDay ? { ...resumed, dayEnd: nextNewYorkClose(now), dayStartEquity: account.equity } : c, account.cash, account.equity, newDay);
  const levels = challengeLevels(day, account.initialBalance);
  const end = (status: 'PASSED' | 'FAILED', reason: NonNullable<PaperChallenge['reason']>): PaperChallenge =>
    ({ ...day, status, reason, endedAt: new Date(now).toISOString() });
  if (dec.cmp(account.equity, levels.maxLossEquity) <= 0) return end('FAILED', 'MAX_LOSS');
  const dailyHit = dec.cmp(account.equity, levels.dailyLossEquity) <= 0;
  if (dailyHit && c.dailyLimitAction !== 'PAUSE') return end('FAILED', 'DAILY_LOSS');
  if (!account.openPositions && dec.cmp(account.cash, levels.targetBalance) >= 0) return end('PASSED', 'PROFIT_TARGET');
  return dailyHit && day.pausedUntil !== day.dayEnd ? { ...day, pausedUntil: day.dayEnd } : day;
}
