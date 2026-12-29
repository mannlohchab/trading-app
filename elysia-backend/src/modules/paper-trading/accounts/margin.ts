// Margin of an account with leveraged positions.
//
//  Fully paid positions (leverage 1, the crypto default) are kept apart: their cost is set aside in
//  full, so they neither support leveraged positions nor get closed by a margin stop-out.
//  Leveraged positions share the rest of the account:
//    equity       = cash − cost of fully paid positions + unrealized P/L of leveraged positions
//    used margin  = Σ margin of leveraged positions
//    margin level = equity ÷ used margin, in percent
//    free margin  = cash − everything reserved + unrealized P/L of leveraged positions
//  Unrealized profit supports leveraged positions only: a fully paid purchase needs real cash,
//  or it would keep money that a later loss takes back. Unrealized losses count against both.
//  At MARGIN.callLevel the account is warned; at MARGIN.stopOutLevel the engine closes the position
//  losing the most, and repeats until the level is back above it.
import { and, eq, gt } from 'drizzle-orm';
import { paperPositions } from '../../../db/schema';
import type { AppDatabase } from '../../../db/types';
import { dec, type Decimal } from '../../backtesting';
import { marketOpen } from '../../market/domain/trading-hours';
import { tradableQuote } from '../execution/market-conditions';
import type { MarketNews } from '../execution/market-news';
import { isForex, maxQuoteAgeMs } from '../instruments/contract-specs';
import type { Db, PaperTradingRepository } from '../paper-trading.repository';
import type { MarketPrices, PositionSide, Quote, SymbolRules } from '../paper-trading.types';
import type { CurrencyConverter } from './currency';
import type { AccountRow } from './ledger';

/** Price a position would close at: the bid for a long, the ask for a short. */
export const markPrice = (side: PositionSide, q: Quote): Decimal => (side === 'LONG' ? q.bid ?? q.last : q.ask ?? q.last);

/** Whether a quote can value a position: a fresh one, or the last one of a market that is closed. */
export const usableMark = (rules: Pick<SymbolRules, 'exchange' | 'symbol'>, q: Quote, now: number) =>
  !isForex(rules.exchange) ? now - q.time <= maxQuoteAgeMs(rules.exchange)
    : marketOpen(rules.symbol, q.time) && (now - q.time <= maxQuoteAgeMs(rules.exchange) || !marketOpen(rules.symbol, now));

export const leverageFor = (account: Pick<AccountRow, 'forexLeverage' | 'cryptoLeverage'>, exchange: string) =>
  (isForex(exchange) ? account.forexLeverage : account.cryptoLeverage);

export const marginFor = (cost: Decimal, rate: Decimal, leverage: number) => dec.div(dec.mul(cost, rate), String(leverage));

export type MarginPosition = { side: PositionSide; quantity: Decimal; averageEntryPrice: Decimal; collateral: Decimal; leverage: number };
/** Current price and conversion rate of a position's symbol. */
export type Mark = { price: Decimal; rate: Decimal };

/** Unrealized P/L in the account's currency. */
export function accountPnl(p: Pick<MarginPosition, 'side' | 'quantity' | 'averageEntryPrice'>, mark: Mark): Decimal {
  const perUnit = p.side === 'LONG' ? dec.sub(mark.price, p.averageEntryPrice) : dec.sub(p.averageEntryPrice, mark.price);
  return dec.mul(dec.mul(perUnit, p.quantity), mark.rate);
}

export type MarginState = { equity: Decimal; usedMargin: Decimal; freeMargin: Decimal; floatingPnl: Decimal; marginLevel: Decimal | null };

/** The unrealized P/L that may support new exposure at this leverage. */
export const usableFloating = (floating: Decimal, leverage: number) => (leverage > 1 ? floating : dec.min(['0', floating]));

/** `positions` are all open positions; one without a mark counts with no unrealized P/L. */
export function marginState(cash: Decimal, reserved: Decimal, positions: (MarginPosition & { mark: Mark | null })[]): MarginState {
  const leveraged = positions.filter(p => p.leverage > 1);
  const paid = dec.sum(positions.filter(p => p.leverage <= 1).map(p => p.collateral));
  const floatingPnl = dec.sum(leveraged.map(p => (p.mark ? accountPnl(p, p.mark) : '0')));
  const usedMargin = dec.sum(leveraged.map(p => p.collateral));
  const equity = dec.add(dec.sub(cash, paid), floatingPnl);
  return {
    equity, usedMargin, floatingPnl,
    freeMargin: dec.add(dec.sub(cash, reserved), floatingPnl),
    marginLevel: dec.cmp(usedMargin, '0') > 0 ? dec.round(dec.percent(equity, usedMargin), 2) : null,
  };
}

/** Marks per symbol id, for the account's leveraged positions. `open`: the position can be closed now, at this price. */
export type Marks = Map<string, Quote & { rate: Decimal; rules: SymbolRules; news: boolean; open: boolean }>;

export class MarginService {
  /** The last usable quote per symbol: still the best estimate of a position's value while its feed is silent. */
  private readonly known = new Map<string, Quote>();
  constructor(private readonly deps: { db: AppDatabase; repo: PaperTradingRepository; prices: MarketPrices; rates: CurrencyConverter; news: MarketNews; clock: { now(): Date } }) {}

  /** Current prices for the account's leveraged positions. Reads market data, so never call it inside a transaction. */
  async marks(accountId: string): Promise<Marks> {
    const rows = await this.deps.db.select({ symbolId: paperPositions.symbolId, lastMarkPrice: paperPositions.lastMarkPrice, lastMarkAt: paperPositions.lastMarkAt }).from(paperPositions)
      .where(and(eq(paperPositions.paperAccountId, accountId), eq(paperPositions.status, 'OPEN'), gt(paperPositions.leverage, 1)));
    const marks: Marks = new Map();
    const now = this.deps.clock.now().getTime();
    if (rows.length) await this.deps.news.refresh();
    await Promise.all(rows.map(async r => {
      const rules = await this.deps.repo.symbolRulesById(r.symbolId);
      if (!rules) return;
      const [quote, rate] = await Promise.all([this.deps.prices.quote(rules), this.deps.rates.rate(rules.quoteAsset)]);
      if (!rate) return;
      const usable = quote !== null && usableMark(rules, quote, now);
      const real = quote !== null && (!isForex(rules.exchange) || marketOpen(rules.symbol, quote.time));
      const seen = this.known.get(r.symbolId);
      if (real && !(seen && seen.time <= now && seen.time > quote.time)) this.known.set(r.symbolId, quote);
      // Without a fresh price a position keeps its last known value. Counting it as zero would free
      // margin that is lost, or stop out another position that this one supports.
      const last = this.known.get(r.symbolId)
        ?? (r.lastMarkPrice && r.lastMarkAt ? { last: dec.from(r.lastMarkPrice), bid: null, ask: null, time: r.lastMarkAt.getTime(), source: 'rest' as const } : null);
      const mark = usable ? quote : last;
      if (mark) marks.set(r.symbolId, {
        ...mark, rate, rules, news: this.deps.news.active(rules, mark.time), open: usable && (!isForex(rules.exchange) || marketOpen(rules.symbol, now)),
      });
    }));
    return marks;
  }

  /** Margin of a locked (or just read) account, valued with `marks`. */
  async state(db: Db, account: AccountRow, marks: Marks) {
    const rows = await db.select().from(paperPositions).where(and(eq(paperPositions.paperAccountId, account.id), eq(paperPositions.status, 'OPEN')));
    const positions = rows.map(p => {
      const m = marks.get(p.symbolId);
      return {
        id: p.id, symbolId: p.symbolId, side: p.side, quantity: dec.from(p.quantity), averageEntryPrice: dec.from(p.averageEntryPrice),
        collateral: dec.from(p.collateral), leverage: p.leverage,
        mark: m ? { price: markPrice(p.side, tradableQuote(m, m.rules, account.accountType, m.news)), rate: m.rate } : null,
        marketOpen: m?.open ?? false,
      };
    });
    return { ...marginState(dec.from(account.currentBalance), dec.from(account.reservedBalance), positions), positions };
  }
}
