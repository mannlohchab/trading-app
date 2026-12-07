// What the TradingView adapter serves: NSE's most traded names plus the two headline indices, and
// the major currency pairs with the INR crosses. Each app symbol maps to one TradingView symbol.
import type { MarketType } from '../../domain/market-options';

export const NSE_EXCHANGE = 'NSE';
export const FOREX_EXCHANGE = 'FOREX';

export type TvListing = {
  /** Symbol as the app knows it, e.g. "RELIANCE" or "EURUSD". */
  symbol: string;
  /** Symbol on the data API, e.g. "NSE:RELIANCE" or "FX:EURUSD". */
  tvSymbol: string;
  baseAsset: string;
  quoteAsset: string;
  marketType: MarketType;
  /** Shown when the quote carries no precision. */
  fallbackPrecision: number;
  index?: boolean;
};

const nse = (symbol: string, index = false): TvListing => ({
  symbol,
  tvSymbol: `NSE:${symbol}`,
  baseAsset: symbol,
  quoteAsset: 'INR',
  marketType: 'SPOT',
  fallbackPrecision: 2,
  ...(index ? { index: true } : {}),
});

/** FX majors live on FX:, the INR crosses only on FX_IDC:. */
const fx = (pair: string, source: 'FX' | 'FX_IDC' = 'FX'): TvListing => ({
  symbol: pair,
  tvSymbol: `${source}:${pair}`,
  baseAsset: pair.slice(0, 3),
  quoteAsset: pair.slice(3),
  marketType: 'FOREX',
  fallbackPrecision: pair.endsWith('JPY') ? 3 : pair.endsWith('INR') ? 4 : 5,
});

export const NSE_LISTINGS: TvListing[] = [
  nse('NIFTY', true),
  nse('BANKNIFTY', true),
  nse('RELIANCE'),
  nse('TCS'),
  nse('HDFCBANK'),
  nse('ICICIBANK'),
  nse('INFY'),
  nse('SBIN'),
  nse('BHARTIARTL'),
  nse('ITC'),
  nse('LT'),
  nse('HCLTECH'),
  nse('AXISBANK'),
  nse('KOTAKBANK'),
  nse('BAJFINANCE'),
  nse('MARUTI'),
  nse('SUNPHARMA'),
  nse('TITAN'),
  nse('TATAMOTORS'),
  nse('TATASTEEL'),
  nse('WIPRO'),
  nse('ADANIENT'),
  nse('NTPC'),
  nse('POWERGRID'),
  nse('ULTRACEMCO'),
  nse('ASIANPAINT'),
];

export const FOREX_LISTINGS: TvListing[] = [
  fx('EURUSD'),
  fx('GBPUSD'),
  fx('USDJPY'),
  fx('AUDUSD'),
  fx('USDCAD'),
  fx('USDCHF'),
  fx('NZDUSD'),
  fx('USDINR', 'FX_IDC'),
  fx('EURINR', 'FX_IDC'),
  fx('GBPINR', 'FX_IDC'),
  fx('JPYINR', 'FX_IDC'),
];
