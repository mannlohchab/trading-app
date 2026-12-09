// What the FastForex adapter serves as the FOREX exchange: the pairs the TradingView gateway lists
// (majors plus the INR crosses), so the app's symbols stay the same when the source changes.
// FastForex names FX pairs exactly like the app ("EURUSD").
import type { Instrument } from '../../domain/types';
import { FOREX_EXCHANGE, FOREX_LISTINGS } from '../tradingview/tradingview-catalog';

export { FOREX_EXCHANGE };

export type FastForexListing = {
  /** Symbol as the app and FastForex know it, e.g. "EURUSD". */
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  /** Decimals shown: 5 for most pairs, 3 for JPY quotes, 4 for INR quotes. */
  precision: number;
};

export const FASTFOREX_LISTINGS: FastForexListing[] = FOREX_LISTINGS.map(l => ({
  symbol: l.symbol,
  baseAsset: l.baseAsset,
  quoteAsset: l.quoteAsset,
  precision: l.fallbackPrecision,
}));

export function listingToInstrument(listing: FastForexListing): Instrument {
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
    // Prices are FastForex bid prices (its OHLC history is bid-based too).
    metadata: { source: 'FASTFOREX', price: 'bid' },
  };
}
