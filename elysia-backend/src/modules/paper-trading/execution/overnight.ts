// Illustrative financing for the simulator. Forex and gold values are in USDT per lot
// per night, including a financing markup. Negative rates are debits to the trader.
import { dec, type Decimal } from '../../backtesting';
import { contractSpec, isForex } from '../instruments/contract-specs';
import type { PositionSide } from '../paper-trading.types';
import { DAY_MS, newYorkClose } from './new-york-close';

const SWAPS: {
  forex: Record<string, readonly [long: Decimal, short: Decimal]>;
  cryptoDailyPercent: Decimal;
} = {
  forex: {
    EURUSD: ['-7.50', '2.10'],
    GBPUSD: ['-2.50', '-3.70'],
    USDJPY: ['8.50', '-15.20'],
    AUDUSD: ['0.40', '-5.50'],
    USDCAD: ['3.20', '-7.40'],
    USDCHF: ['6.80', '-11.60'],
    NZDUSD: ['-4.30', '-1.30'],
    USDINR: ['-9.20', '3.80'],
    EURINR: ['-13.60', '6.30'],
    GBPINR: ['-11.20', '4.50'],
    JPYINR: ['-0.13', '0.07'],
    XAUUSD: ['-38.00', '15.00'],
  },
  cryptoDailyPercent: '0.02',
};

export function overnightRates(exchange: string, symbol: string, leverage: number) {
  const pair = isForex(exchange) ? SWAPS.forex[symbol] : undefined;
  return {
    swapLong: pair ? dec.from(pair[0]) : null,
    swapShort: pair ? dec.from(pair[1]) : null,
    swapDailyPercent: !isForex(exchange) && leverage > 1 ? SWAPS.cryptoDailyPercent : null,
  };
}

export type Rollover = { time: number; date: string; nights: '1' | '3' };

/** Scheduled rollovers after the position opened or was last charged, through the sweep time. */
export function dueRollovers(forex: boolean, after: number, through: number): Rollover[] {
  const due: Rollover[] = [];
  for (let day = Math.floor(after / DAY_MS) * DAY_MS; day <= through; day += DAY_MS) {
    const time = forex ? newYorkClose(day) : day;
    if (time <= after || time > through) continue;
    const date = new Date(day);
    const weekday = date.getUTCDay();
    if (forex && (weekday === 0 || weekday === 6)) continue;
    due.push({ time, date: date.toISOString().slice(0, 10), nights: forex && weekday === 3 ? '3' : '1' });
  }
  return due;
}

/** Signed cost for the ledger: positive means cash leaves the account. */
export function overnightCost(exchange: string, symbol: string, leverage: number, side: PositionSide, quantity: Decimal, mark: Decimal, rollover: Rollover): Decimal {
  const rates = overnightRates(exchange, symbol, leverage);
  const size = contractSpec(exchange, symbol).contractSize;
  if (size) {
    const perLot = side === 'LONG' ? rates.swapLong : rates.swapShort;
    return dec.mul(dec.mul(dec.div(quantity, size), dec.sub('0', perLot ?? '0')), rollover.nights);
  }
  const fraction = dec.div(rates.swapDailyPercent ?? '0', '100');
  return dec.mul(dec.mul(quantity, mark), fraction);
}
