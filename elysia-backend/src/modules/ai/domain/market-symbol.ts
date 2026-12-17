// Which exchange a symbol the model names belongs to. Crypto pairs live on BINANCE (BTCUSDT); spot
// forex on FOREX (EURUSD, USDINR), served by EODHD or another configured forex source.

export const AI_EXCHANGES = ['BINANCE', 'FOREX', 'NSE'] as const;
export type AiExchange = (typeof AI_EXCHANGES)[number];

const FX_CODES = new Set([
  'USD', 'EUR', 'GBP', 'JPY', 'CHF', 'AUD', 'CAD', 'NZD', 'INR', 'CNH', 'SGD', 'HKD', 'SEK', 'NOK', 'DKK',
  'ZAR', 'MXN', 'TRY', 'PLN', 'XAU', 'XAG',
]);

/** "eur/usd", "EUR-USD", "btcusdt" → "EURUSD", "BTCUSDT". */
export const normalizeSymbol = (raw: string) => raw.toUpperCase().replace(/[^A-Z0-9]/g, '');

export function isForexPair(symbol: string): boolean {
  const s = normalizeSymbol(symbol);
  return s.length === 6 && FX_CODES.has(s.slice(0, 3)) && FX_CODES.has(s.slice(3));
}

/** The exchange the model asked for, or the one the symbol's shape implies. */
export function resolveExchange(symbol: string, requested?: string): AiExchange {
  // "FX" is what other apps call spot forex; here it is FOREX.
  const asked = requested?.toUpperCase() === 'FX' ? 'FOREX' : requested?.toUpperCase();
  if (asked && (AI_EXCHANGES as readonly string[]).includes(asked)) return asked as AiExchange;
  return isForexPair(symbol) ? 'FOREX' : 'BINANCE';
}
