// What the TrueData adapter serves as the NSE exchange: the same names the TradingView gateway
// lists (so watchlists, strategies and charts keep their symbols when the source changes), mapped to
// TrueData's own symbol names. Equities use the plain NSE symbol; indices have spelled-out names.
import type { Instrument } from '../../domain/types';
import { NSE_EXCHANGE, NSE_LISTINGS } from '../tradingview/tradingview-catalog';

export { NSE_EXCHANGE };

export type TrueDataListing = {
  /** Symbol as the app knows it, e.g. "RELIANCE" or "NIFTY". */
  symbol: string;
  /** Symbol on TrueData, e.g. "RELIANCE" or "NIFTY 50". */
  tdSymbol: string;
  index: boolean;
};

/** TrueData names that differ from the app symbol. */
const TRUEDATA_NAMES: Record<string, string> = {
  NIFTY: 'NIFTY 50',
  BANKNIFTY: 'NIFTY BANK',
};

export const TRUEDATA_NSE_LISTINGS: TrueDataListing[] = NSE_LISTINGS.map(l => ({
  symbol: l.symbol,
  tdSymbol: TRUEDATA_NAMES[l.symbol] ?? l.symbol,
  index: l.index === true,
}));

/** NSE prices are quoted in paise (two decimals). */
export const NSE_PRICE_PRECISION = 2;
/** NSE equities open at 09:15 IST (555 minutes after midnight); intraday bars line up with the open. */
export const NSE_SESSION_ANCHOR_MINUTES = 9 * 60 + 15;

export function listingToInstrument(listing: TrueDataListing): Instrument {
  return {
    exchange: NSE_EXCHANGE,
    symbol: listing.symbol,
    baseAsset: listing.symbol,
    quoteAsset: 'INR',
    marketType: 'SPOT',
    pricePrecision: NSE_PRICE_PRECISION,
    quantityPrecision: 0,
    // NSE's tick size depends on the price band (₹0.01 to ₹1); 0.01 is the finest it allows.
    tickSize: '0.01',
    stepSize: '1',
    isActive: true,
    metadata: { source: 'TRUEDATA', tdSymbol: listing.tdSymbol, ...(listing.index ? { index: true } : {}) },
  };
}
