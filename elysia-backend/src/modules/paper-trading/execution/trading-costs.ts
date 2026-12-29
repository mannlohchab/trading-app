// What a fill costs, by market and account type (pure).
//  Crypto: a percentage of the order's value.
//  Forex and gold: STANDARD accounts pay in the spread only; RAW accounts pay a commission per lot.
import { dec, type Decimal } from '../../backtesting';
import { contractSpec, isForex } from '../instruments/contract-specs';
import { EXECUTION } from '../paper-trading.constants';
import type { SymbolRules } from '../paper-trading.types';
import type { ExecutionSettings } from './execution.types';

export type AccountType = 'STANDARD' | 'RAW';

export function executionFor(accountType: AccountType, exchange: string): ExecutionSettings {
  if (!isForex(exchange)) return { commissionPercent: EXECUTION.commissionPercent, slippageBps: EXECUTION.slippageBps };
  return { commissionPercent: '0', slippageBps: 0, commissionPerLot: accountType === 'RAW' ? EXECUTION.rawCommissionPerLot : '0' };
}

/** Commission on a fill in the account's currency, rounded up to 8 decimals (never undercharge). */
export function feeFor(settings: ExecutionSettings, rules: Pick<SymbolRules, 'exchange' | 'symbol'>, quantity: Decimal, price: Decimal, rate: Decimal): Decimal {
  const percent = dec.div(dec.mul(dec.mul(dec.mul(quantity, price), rate), settings.commissionPercent), '100');
  const { contractSize } = contractSpec(rules.exchange, rules.symbol);
  const perLot = settings.commissionPerLot && contractSize ? dec.mul(dec.div(quantity, contractSize), settings.commissionPerLot) : '0';
  return dec.ceilToStep(dec.add(percent, perLot), '0.00000001');
}
