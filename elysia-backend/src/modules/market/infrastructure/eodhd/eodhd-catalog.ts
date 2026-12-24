// What the EODHD adapter serves as the FOREX exchange: the pairs the TradingView gateway lists
// (majors plus the INR crosses), so the app's symbols stay the same when the source changes,
// plus spot gold, which only EODHD serves here.
// EODHD names a pair "EURUSD.FOREX" over REST and "EURUSD" on its WebSocket.
import type { Instrument } from '../../domain/types';
import { FOREX_EXCHANGE, FOREX_LISTINGS } from '../tradingview/tradingview-catalog';

export { FOREX_EXCHANGE };

export type EodhdListing = {
  /** Symbol as the app and EODHD's WebSocket know it, e.g. "EURUSD". */
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  /** Decimals shown: 5 for most pairs, 3 for JPY quotes, 4 for INR quotes. */
  precision: number;
};

export const EODHD_LISTINGS: EodhdListing[] = [
  ...FOREX_LISTINGS.map(l => ({
    symbol: l.symbol,
    baseAsset: l.baseAsset,
    quoteAsset: l.quoteAsset,
    precision: l.fallbackPrecision,
  })),
  // US dollars per troy ounce; a quantity of 1 is one ounce.
  { symbol: 'XAUUSD', baseAsset: 'XAU', quoteAsset: 'USD', precision: 2 },
];

/** EODHD's REST ticker for a pair. */
export const restTicker = (symbol: string) => `${symbol}.FOREX`;

export function listingToInstrument(listing: EodhdListing): Instrument {
  return {
    exchange: FOREX_EXCHANGE,
    symbol: listing.symbol,
    baseAsset: listing.baseAsset,
    quoteAsset: listing.quoteAsset,
    marketType: 'FOREX',
    pricePrecision: listing.precision,
    quantityPrecision: 2,
    tickSize: (10 ** -listing.precision).toFixed(listing.precision),
    stepSize: '0.01',
    isActive: true,
    // Live prices are EODHD's streamed bid.
    metadata: { source: 'EODHD', price: 'bid' },
  };
}
