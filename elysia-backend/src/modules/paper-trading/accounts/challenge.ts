// Prop firm challenge rules. Pure: what an account's challenge should become at a given equity.
import type { PaperChallenge } from '../../../db/schema/paper-trading/paper-accounts';
import { dec, type Decimal } from '../../backtesting';
import { nextNewYorkClose } from '../execution/new-york-close';

export type ChallengeRules = Pick<PaperChallenge, 'profitTargetPct' | 'maxDailyLossPct' | 'maxTotalLossPct'>;

export const startChallenge = (rules: ChallengeRules, initialBalance: Decimal, now: number): PaperChallenge =>
  ({ ...rules, status: 'ACTIVE', dayEnd: nextNewYorkClose(now), dayStartEquity: initialBalance });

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
  const day = now < c.dayEnd ? c : { ...c, dayEnd: nextNewYorkClose(now), dayStartEquity: account.equity };
  const levels = challengeLevels(day, account.initialBalance);
  const end = (status: 'PASSED' | 'FAILED', reason: NonNullable<PaperChallenge['reason']>): PaperChallenge =>
    ({ ...day, status, reason, endedAt: new Date(now).toISOString() });
  if (dec.cmp(account.equity, levels.maxLossEquity) <= 0) return end('FAILED', 'MAX_LOSS');
  if (dec.cmp(account.equity, levels.dailyLossEquity) <= 0) return end('FAILED', 'DAILY_LOSS');
  if (!account.openPositions && dec.cmp(account.cash, levels.targetBalance) >= 0) return end('PASSED', 'PROFIT_TARGET');
  return day;
}
