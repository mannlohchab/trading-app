// Everything a client needs to size and price an order on one market, for one account.
import type { AccountRepository } from '../accounts/account.repository';
import type { CurrencyConverter } from '../accounts/currency';
import { leverageFor } from '../accounts/margin';
import { normalizeSymbol } from '../../market/domain/rules';
import { maxQuantity, paperMarketOpen, paperNextOpen, typicalSpread } from '../execution/market-conditions';
import { overnightRates } from '../execution/overnight';
import { executionFor } from '../execution/trading-costs';
import { PAPER_CURRENCY } from '../paper-trading.constants';
import { PaperError } from '../paper-trading.errors';
import type { PaperTradingRepository } from '../paper-trading.repository';
import { contractSpec } from './contract-specs';

export class InstrumentService {
  constructor(private readonly deps: { accounts: AccountRepository; repo: PaperTradingRepository; rates: CurrencyConverter; clock: { now(): Date } }) {}

  async get(userId: string, accountId: string, exchange: string, symbolInput: string) {
    const account = await this.deps.accounts.getForUser(userId, accountId);
    if (!account) throw new PaperError('NOT_FOUND', 'Paper account not found.');
    const symbol = normalizeSymbol(symbolInput);
    const rules = symbol ? await this.deps.repo.symbolRules(exchange, symbol) : null;
    if (!rules) throw new PaperError('UNKNOWN_SYMBOL', `${symbolInput} is not an active ${exchange} market.`);
    const spec = contractSpec(rules.exchange, rules.symbol);
    const execution = executionFor(account.accountType, rules.exchange);
    const now = this.deps.clock.now().getTime();
    const leverage = leverageFor(account, rules.exchange);
    return {
      exchange: rules.exchange, symbol: rules.symbol, baseAsset: rules.baseAsset, quoteAsset: rules.quoteAsset, accountCurrency: PAPER_CURRENCY,
      tickSize: rules.tickSize, quantityStep: rules.lotSize, minQuantity: rules.minQuantity, minNotional: rules.minNotional,
      contractSize: spec.contractSize, pipSize: spec.pipSize,
      /** Account currency per unit of the quote currency; null while no price for it is known. */
      conversionRate: await this.deps.rates.rate(rules.quoteAsset),
      leverage, ...overnightRates(rules.exchange, rules.symbol, leverage),
      commissionPercent: execution.commissionPercent, commissionPerLot: execution.commissionPerLot ?? '0', slippageBps: execution.slippageBps,
      typicalSpread: typicalSpread(rules, account.accountType), maxQuantity: maxQuantity(rules),
      marketOpen: paperMarketOpen(rules, now), nextOpen: paperNextOpen(rules, now),
    };
  }
}
