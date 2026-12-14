// Which market a story belongs to, for grouping the day's news by Forex, Indian and Crypto.
// A story gets one market: the feed it came from when that feed covers one market, otherwise what
// the text and tags say. Stories that fit none (e.g. US stocks) have no market.
import { mentionsCrypto } from './article';
import { isKnownCryptoCode, isKnownMacroCode } from './impacts';

export type Market = 'forex' | 'indian' | 'crypto';
export const MARKETS: Market[] = ['forex', 'indian', 'crypto'];

/** Feeds that cover a single market (ids of RSS sources and aggregators). */
const PROVIDER_MARKET: Record<string, Market> = {
  economictimes: 'indian', livemint: 'indian',
  fxstreet: 'forex', forexlive: 'forex',
  coindesk: 'crypto', cointelegraph: 'crypto', theblock: 'crypto', decrypt: 'crypto', cryptoslate: 'crypto',
  cryptopanic: 'crypto', 'cryptocurrency-cv': 'crypto',
};

const INDIAN = /\b(nifty|sensex|nse|bse|sebi|rbi|dalal street|indian (?:rupee|stocks?|markets?|economy)|india'?s|rupee|lakh crore|mumbai)\b/i;
const FOREX = /\b(forex|fx market|currency pair|central bank|rate (?:cut|hike)|fed|ecb|boj|dollar index)\b/i;

export function marketOf(article: { providers: string[]; title: string; summary: string | null; assets: string[] }): Market | null {
  for (const id of article.providers) {
    const market = PROVIDER_MARKET[id.toLowerCase()];
    if (market) return market;
  }
  const text = `${article.title} ${article.summary ?? ''}`;
  if (article.assets.some(isKnownCryptoCode) || mentionsCrypto(text)) return 'crypto';
  if (INDIAN.test(text)) return 'indian';
  if (article.assets.some(isKnownMacroCode) || FOREX.test(text)) return 'forex';
  return null;
}
