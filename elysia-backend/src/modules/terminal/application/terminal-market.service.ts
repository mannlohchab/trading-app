// Market data for the terminal, served from our market module. Only translates: what
// instruments exist, candles and tickers all come from MarketDataService.
import { MarketError } from '../../market/application/errors';
import type { MarketDataService } from '../../market/application/market-data.service';
import { LIMITS } from '../../market/domain/rules';
import { terminalExchange, terminalKey, ourExchange, ourTimeframe, parseTerminalKey, SUPPORTED_TERMINAL_TIMEFRAMES, toTerminalBar, toTerminalInstrument, toTerminalQuote, type TerminalInstrument } from '../domain/terminal-shapes';

export type TerminalMarketErrorCode = 'UNKNOWN_INSTRUMENT' | 'UNSUPPORTED_TIMEFRAME';
export class TerminalMarketError extends Error {
  constructor(readonly code: TerminalMarketErrorCode, message: string) {
    super(message);
    this.name = 'TerminalMarketError';
  }
}

const CANDLES_PER_CALL = LIMITS.candlesMax;
/** Older-history requests page backwards at most this many times (about 6,000 bars). */
const MAX_PAGES = 6;
const QUOTE_KEYS_MAX = 250;

const SOURCE_LABEL: Record<string, string> = {
  BINANCE: 'Binance market data',
  NSE: 'NSE market data',
  FOREX: 'Forex market data',
};

export class TerminalMarketService {
  constructor(private readonly market: MarketDataService, private readonly clock: { now: () => Date } = { now: () => new Date() }) {}

  async search(input: { q?: string; exch?: string; type?: string; limit?: number }): Promise<TerminalInstrument[]> {
    const limit = Math.min(100, Math.max(1, input.limit ?? 30));
    const query = (input.q ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 30);
    const exchanges = (await this.market.listExchanges()).map(e => e.code);
    const wanted = input.exch ? exchanges.filter(e => e === ourExchange(input.exch!)) : exchanges;
    const pages = await Promise.all(wanted.map(exchange => this.market.searchSymbols({ exchange, query: query || undefined, limit })));
    let rows = pages.flatMap(p => p.items).map(toTerminalInstrument);
    if (input.type) rows = rows.filter(r => r.type === input.type!.toUpperCase());
    // Exact symbol first, then symbols starting with the query, then the rest.
    const rank = (r: TerminalInstrument) => (r.symbol === query ? 0 : r.symbol.startsWith(query) ? 1 : 2);
    return rows.sort((a, b) => rank(a) - rank(b) || a.symbol.length - b.symbol.length).slice(0, limit);
  }

  async instrument(key: string): Promise<TerminalInstrument> {
    const parsed = parseTerminalKey(key);
    const found = parsed && await this.market.findInstrument(parsed.exchange, parsed.symbol);
    if (!found) throw new TerminalMarketError('UNKNOWN_INSTRUMENT', 'Unknown instrument (contracts expire; search again)');
    return toTerminalInstrument(found);
  }

  /**
   * Bars for one instrument. Without `start`, the latest page; with it, pages backwards from `end`
   * (or now) until `start` is reached. Times are Unix seconds, as the terminal uses.
   */
  async history(input: { key: string; tf: string; start?: number; end?: number }) {
    const timeframe = ourTimeframe(input.tf);
    if (!timeframe) {
      throw new TerminalMarketError('UNSUPPORTED_TIMEFRAME', `The ${input.tf} interval is not available. Use ${SUPPORTED_TERMINAL_TIMEFRAMES.join(', ')}.`);
    }
    const instrument = await this.instrument(input.key);
    const parsed = parseTerminalKey(input.key)!;
    const startMs = input.start === undefined ? undefined : Math.floor(input.start * 1000);
    let endTime = input.end === undefined ? undefined : Math.floor(input.end * 1000);

    const byTime = new Map<number, ReturnType<typeof toTerminalBar>>();
    let source: 'exchange' | 'store' = 'exchange';
    for (let page = 0; page < (startMs === undefined ? 1 : MAX_PAGES); page++) {
      const result = await this.market.candles({ exchange: parsed.exchange, symbol: parsed.symbol, timeframe, limit: CANDLES_PER_CALL, endTime });
      if (result.source === 'store') source = 'store';
      const candles = result.candles.filter(c => (startMs === undefined || c.openTime >= startMs) && (endTime === undefined || c.openTime <= endTime));
      for (const c of candles) byTime.set(c.openTime, toTerminalBar(c));
      const oldest = result.candles[0]?.openTime;
      // Stop at the start of the data, once `start` is covered, or if paging stops moving back.
      if (oldest === undefined || result.candles.length < CANDLES_PER_CALL || (startMs !== undefined && oldest <= startMs) || (endTime !== undefined && oldest > endTime)) break;
      endTime = oldest - 1;
    }
    const bars = [...byTime.values()].sort((a, b) => a[0] - b[0]);
    return {
      bars,
      tf: input.tf,
      native: input.tf,
      aggregated: false,
      from: bars[0]?.[0] ?? input.start ?? null,
      to: input.end ?? Math.floor(this.clock.now().getTime() / 1000),
      source: source === 'store' ? 'Stored history (the exchange is unavailable right now)' : SOURCE_LABEL[parsed.exchange] ?? `${terminalExchange(parsed.exchange)} market data`,
      instrument,
      utc_sessions: parsed.exchange !== 'NSE',
    };
  }

  /** Quotes keyed by terminal key. Unknown keys get `{key, error, code}` rows instead of failing the batch. */
  async quotes(rawKeys: string[]) {
    const keys = [...new Set(rawKeys.map(k => k.trim()).filter(Boolean))].slice(0, QUOTE_KEYS_MAX);
    const out: Record<string, unknown> = {};
    const bySymbol = new Map<string, Map<string, string>>(); // exchange → symbol → requested key
    for (const key of keys) {
      const parsed = parseTerminalKey(key);
      if (!parsed) { out[key] = { key, error: 'Unknown instrument', code: 'UNKNOWN_SYMBOL' }; continue; }
      const symbols = bySymbol.get(parsed.exchange) ?? new Map<string, string>();
      symbols.set(parsed.symbol, key);
      bySymbol.set(parsed.exchange, symbols);
    }
    await Promise.all([...bySymbol].map(async ([exchange, symbols]) => {
      const list = [...symbols.keys()];
      try {
        for (let i = 0; i < list.length; i += LIMITS.tickersPerRequest) {
          for (const ticker of await this.tickers(exchange, list.slice(i, i + LIMITS.tickersPerRequest), out, symbols)) {
            const key = symbols.get(ticker.symbol) ?? terminalKey(exchange, ticker.symbol);
            out[key] = { ...toTerminalQuote(ticker), key };
          }
        }
      } catch (error) {
        // One exchange being down must not cost the watchlist every other exchange's prices.
        if (!(error instanceof MarketError && error.code === 'PROVIDER_UNAVAILABLE')) throw error;
        for (const key of symbols.values()) out[key] ??= { key, error: error.message, code: error.code };
      }
    }));
    return out;
  }

  /** Tickers for known symbols; unknown ones are recorded in `out` and the rest asked for again. */
  private async tickers(exchange: string, symbols: string[], out: Record<string, unknown>, keys: Map<string, string>) {
    const unknown = (symbol: string, message: string) => {
      const key = keys.get(symbol) ?? terminalKey(exchange, symbol);
      out[key] = { key, error: message, code: 'UNKNOWN_SYMBOL' };
    };
    try {
      return await this.market.tickersFor(exchange, symbols);
    } catch (error) {
      if (!(error instanceof MarketError)) throw error;
      if (error.code === 'UNKNOWN_EXCHANGE') { symbols.forEach(s => unknown(s, 'Unknown exchange')); return []; }
      if (error.code !== 'UNKNOWN_SYMBOL') throw error;
      const bad = new Set((error.details?.symbols as string[] | undefined) ?? []);
      bad.forEach(s => unknown(s, 'Unknown instrument'));
      const rest = symbols.filter(s => !bad.has(s));
      return rest.length && bad.size ? this.market.tickersFor(exchange, rest) : [];
    }
  }
}
