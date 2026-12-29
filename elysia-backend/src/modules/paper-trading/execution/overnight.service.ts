import { and, eq, gt, isNull, lt, lte, or } from 'drizzle-orm';
import { exchanges, paperPositions, tradingSymbols } from '../../../db/schema';
import type { AppDatabase } from '../../../db/types';
import { dec, type Decimal } from '../../backtesting';
import type { MarketDataService } from '../../market/application/market-data.service';
import { LedgerWriter, lockAccount } from '../accounts/ledger';
import { isForex } from '../instruments/contract-specs';
import type { Tx } from '../paper-trading.repository';
import type { Quote, SymbolRules } from '../paper-trading.types';
import { DAY_MS } from './new-york-close';
import { dueRollovers, overnightCost } from './overnight';
import type { PositionRow } from './paper-execution.engine';
import type { QuoteBook } from './quote-book';

export type RolloverPrices = Map<number, Decimal>;

const after = (p: PositionRow) => (p.swapThrough ?? p.openedAt).getTime();
const openOn = (accountId: string, symbolId: string) => and(
  eq(paperPositions.paperAccountId, accountId), eq(paperPositions.symbolId, symbolId), eq(paperPositions.status, 'OPEN'),
);

export class OvernightService {
  constructor(private readonly deps: { db: AppDatabase; market: MarketDataService; quotes: QuoteBook; clock: { now(): Date } }) {}

  /** Catch up before a fill changes the quantity. Forex and gold rates do not need a market price. */
  async beforeFill(accountId: string, rules: SymbolRules): Promise<RolloverPrices> {
    if (isForex(rules.exchange)) return new Map();
    const midnight = new Date(Math.floor(this.deps.clock.now().getTime() / DAY_MS) * DAY_MS);
    const [position] = await this.deps.db.select().from(paperPositions).where(and(
      openOn(accountId, rules.id), gt(paperPositions.leverage, 1), lt(paperPositions.openedAt, midnight),
      or(isNull(paperPositions.swapThrough), lt(paperPositions.swapThrough, midnight)),
    ));
    return position ? this.cryptoPrices(position, rules.exchange, rules.symbol, midnight) : new Map();
  }

  private async cryptoPrices(position: PositionRow, exchange: string, symbol: string, through: Date): Promise<RolloverPrices> {
    const quote: Quote | null = this.deps.quotes.latest(exchange, symbol);
    const prices: RolloverPrices = new Map();
    for (const { time } of dueRollovers(false, after(position), through.getTime())) {
      const { candles } = await this.deps.market.candles({ exchange, symbol, timeframe: '1m', endTime: time - 1, limit: 1 }).catch(() => ({ candles: [] }));
      const closing = candles.find(c => c.closeTime === time - 1);
      if (closing) prices.set(time, dec.from(closing.close));
      else if (quote && quote.time <= time && quote.time >= time - 60_000) prices.set(time, quote.last);
    }
    return prices;
  }

  async sweep() {
    const now = this.deps.clock.now();
    const rows = await this.deps.db.select({ position: paperPositions, exchange: exchanges.code, symbol: tradingSymbols.symbol })
      .from(paperPositions).innerJoin(tradingSymbols, eq(tradingSymbols.id, paperPositions.symbolId)).innerJoin(exchanges, eq(exchanges.id, tradingSymbols.exchangeId))
      .where(and(
        eq(paperPositions.status, 'OPEN'), lt(paperPositions.openedAt, now), or(isNull(paperPositions.swapThrough), lte(paperPositions.swapThrough, now)),
        or(eq(exchanges.code, 'FOREX'), gt(paperPositions.leverage, 1)),
      ));

    for (const { position, exchange, symbol } of rows) {
      const forex = isForex(exchange);
      if (!dueRollovers(forex, after(position), now.getTime()).length) continue;
      const prices = forex ? new Map() : await this.cryptoPrices(position, exchange, symbol, now);
      await this.deps.db.transaction(async tx => {
        const account = await lockAccount(tx, position.paperAccountId);
        if (!account) return;
        const [current] = await tx.select().from(paperPositions).where(and(eq(paperPositions.id, position.id), eq(paperPositions.status, 'OPEN'))).for('update');
        if (!current) return;
        const ledger = new LedgerWriter(tx, account, now);
        await settleOvernight(tx, ledger, current, exchange, symbol, now, prices);
        await ledger.commit();
      });
    }
  }
}

/** Recheck the cursor under the position and account locks, including when two sweeps overlap. */
export async function settleOvernight(tx: Tx, ledger: LedgerWriter, p: PositionRow, exchange: string, symbol: string, now: Date, prices: RolloverPrices) {
  const forex = isForex(exchange);
  if (!forex && p.leverage <= 1) return;
  let swap = dec.from(p.swap);
  let through = p.swapThrough;
  for (const rollover of dueRollovers(forex, after(p), now.getTime())) {
    // Older rollovers may have no stored candle or stream price. Use the last execution mark available at that time.
    const mark = prices.get(rollover.time) ?? (p.lastMarkAt && p.lastMarkAt.getTime() <= rollover.time ? p.lastMarkPrice : null) ?? p.averageEntryPrice;
    const amount = overnightCost(exchange, symbol, p.leverage, p.side, p.quantity, mark, rollover);
    if (!dec.isZero(amount)) ledger.overnight(`swap:${p.id}:${rollover.date}`, amount, {
      positionId: p.id, date: rollover.date, nights: rollover.nights, quantity: dec.from(p.quantity), ...(!forex && { mark: dec.from(mark) }),
    });
    swap = dec.add(swap, amount);
    through = new Date(rollover.time);
  }
  if (through !== p.swapThrough) await tx.update(paperPositions).set({ swap, swapThrough: through }).where(eq(paperPositions.id, p.id));
}
