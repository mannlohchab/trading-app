import { ProviderUnavailableError } from '../../application/errors';
import type { MarketDataProvider } from '../../application/ports';
import type { Timeframe } from '../../domain/market-options';
import { normalizeDecimal } from '../../domain/rules';
import type { Candle, Ticker } from '../../domain/types';
import { contractToInstrument, DHAN_SEGMENT, FOREX, type DhanContract, type DhanContractBook } from './dhan-contracts';
import type { DhanHttp } from './dhan-http';
import { bucketStart, istDate, istDateTime, nextBucketStart } from './dhan-time';

const DAY = 86_400_000;
const INSTRUMENT = 'FUTCUR';
/** Longest range Dhan serves in one intraday request. */
const INTRADAY_WINDOW_DAYS = 90;
const MAX_INTRADAY_REQUESTS = 4;

/** Dhan serves 1/5/15/25/60-minute and daily bars; the other timeframes are built from those. */
const SOURCE: Record<Timeframe, { interval: number | 'D'; base: Timeframe; ratio: number }> = {
  '1m': { interval: 1, base: '1m', ratio: 1 },
  '5m': { interval: 5, base: '5m', ratio: 1 },
  '15m': { interval: 15, base: '15m', ratio: 1 },
  '30m': { interval: 15, base: '15m', ratio: 2 },
  '1h': { interval: 60, base: '1h', ratio: 1 },
  '4h': { interval: 60, base: '1h', ratio: 4 },
  '1d': { interval: 'D', base: '1d', ratio: 1 },
  '1w': { interval: 'D', base: '1d', ratio: 5 },
  '1M': { interval: 'D', base: '1d', ratio: 22 },
};

/** Prices arrive as floats; round them to the contract's tick precision before they become decimals. */
export const price = (value: unknown, precision: number) => normalizeDecimal(Number(value).toFixed(precision));
const count = (value: unknown) => normalizeDecimal(Math.max(0, Number(value) || 0).toFixed(0));

type QuoteItem = {
  last_price?: number; volume?: number; net_change?: number;
  ohlc?: { open?: number; close?: number; high?: number; low?: number };
  depth?: { buy?: { price?: number }[]; sell?: { price?: number }[] };
};
type Bars = { open?: number[]; high?: number[]; low?: number[]; close?: number[]; volume?: number[]; timestamp?: number[] };

/** A ticker from a session snapshot: change is measured from the previous session's close. */
export function makeTicker(input: {
  contract: DhanContract; ltp: number; open?: number; high?: number; low?: number; prevClose?: number;
  volume?: number; bid?: number; ask?: number; time: number;
}): Ticker | null {
  const { contract: c, ltp } = input;
  if (!(ltp > 0)) return null;
  const p = c.pricePrecision;
  const base = input.prevClose && input.prevClose > 0 ? input.prevClose : input.open && input.open > 0 ? input.open : ltp;
  const change = ltp - base;
  const positive = (v: number | undefined) => (v && v > 0 ? price(v, p) : null);
  const volume = Math.max(0, input.volume ?? 0);
  return {
    exchange: FOREX,
    symbol: c.symbol,
    lastPrice: price(ltp, p),
    priceChange: price(change, p),
    priceChangePercent: normalizeDecimal(((change / base) * 100).toFixed(3)),
    openPrice: positive(input.open) ?? price(ltp, p),
    highPrice: positive(input.high) ?? price(ltp, p),
    lowPrice: positive(input.low) ?? price(ltp, p),
    volume: count(volume),
    // Contracts traded × price: only used to rank pairs by activity.
    quoteVolume: price(volume * ltp, p),
    bidPrice: positive(input.bid),
    askPrice: positive(input.ask),
    time: input.time,
  };
}

/** Groups bars into the IST-aligned buckets of `timeframe`. Input oldest first, valid OHLC. */
export function aggregate(bars: Candle[], timeframe: Timeframe, now: number): Candle[] {
  const out: Candle[] = [];
  for (const bar of bars) {
    const openTime = bucketStart(bar.openTime, timeframe);
    const last = out.at(-1);
    if (last && last.openTime === openTime) {
      if (Number(bar.high) > Number(last.high)) last.high = bar.high;
      if (Number(bar.low) < Number(last.low)) last.low = bar.low;
      last.close = bar.close;
      last.volume = normalizeDecimal(String(Number(last.volume) + Number(bar.volume)));
    } else {
      const closeTime = nextBucketStart(bar.openTime, timeframe) - 1;
      out.push({ ...bar, openTime, closeTime, isClosed: closeTime < now });
    }
  }
  return out;
}

/** Dhan REST market data for the front-month NSE currency futures, served as the FOREX exchange. */
export class DhanRestProvider implements MarketDataProvider {
  readonly exchange = FOREX;

  constructor(private readonly options: { http: DhanHttp; contracts: DhanContractBook; now?: () => number }) {}

  async fetchInstruments() {
    return [...(await this.options.contracts.contracts()).values()].map(contractToInstrument);
  }

  async fetchTickers(symbols?: string[]): Promise<Ticker[]> {
    const all = await this.options.contracts.contracts();
    const contracts = [...all.values()].filter(c => !symbols || symbols.includes(c.symbol));
    if (!contracts.length) return [];
    const body = await this.options.http.post<{ data?: Record<string, Record<string, QuoteItem>> }>(
      '/marketfeed/quote', { [DHAN_SEGMENT]: contracts.map(c => Number(c.securityId)) }, 'quote');
    const items = body?.data?.[DHAN_SEGMENT];
    if (!items || typeof items !== 'object') throw new ProviderUnavailableError('Unexpected Dhan quote response');
    const now = this.now();
    return contracts.flatMap(c => {
      const q = items[c.securityId];
      if (!q) return [];
      try {
        const ticker = makeTicker({
          contract: c, ltp: Number(q.last_price), open: q.ohlc?.open, high: q.ohlc?.high, low: q.ohlc?.low,
          prevClose: q.ohlc?.close, volume: q.volume, bid: q.depth?.buy?.[0]?.price, ask: q.depth?.sell?.[0]?.price, time: now,
        });
        return ticker ? [ticker] : [];
      } catch { return []; }
    });
  }

  async fetchCandles(symbol: string, timeframe: Timeframe, { limit, endTime }: { limit: number; endTime?: number }): Promise<Candle[]> {
    const contract = await this.options.contracts.contract(symbol);
    const source = SOURCE[timeframe];
    const now = this.now();
    const end = Math.min(endTime ?? now, now);
    const needed = limit * source.ratio;
    const bars = source.interval === 'D'
      ? await this.daily(contract, end, needed)
      : await this.intraday(contract, source.interval, source.base, end, needed);
    const candles = aggregate(bars.filter(b => b.openTime <= end), timeframe, now);
    return candles.slice(-limit);
  }

  private async intraday(c: DhanContract, interval: number, base: Timeframe, end: number, needed: number) {
    // About 8 trading hours a day, 5 days a week; ask for a little more than that covers.
    const days = Math.ceil(((needed * interval) / 480) * (7 / 5)) + 3;
    let remaining = days, to = end, requests = 0;
    let bars: Candle[] = [];
    while (remaining > 0 && bars.length < needed && requests < MAX_INTRADAY_REQUESTS) {
      const span = Math.min(remaining, INTRADAY_WINDOW_DAYS);
      const from = to - span * DAY;
      const body = await this.options.http.post<Bars>('/charts/intraday', {
        securityId: c.securityId, exchangeSegment: DHAN_SEGMENT, instrument: INSTRUMENT,
        interval: String(interval), oi: false, fromDate: istDateTime(from), toDate: istDateTime(to),
      }, 'data');
      bars = [...this.toBars(body, c, base), ...bars];
      remaining -= span;
      to = from;
      requests++;
    }
    return dedupe(bars);
  }

  private async daily(c: DhanContract, end: number, needed: number) {
    const days = Math.min(Math.ceil(needed * (7 / 5)) + 10, 365 * 20);
    const body = await this.options.http.post<Bars>('/charts/historical', {
      securityId: c.securityId, exchangeSegment: DHAN_SEGMENT, instrument: INSTRUMENT, expiryCode: 0, oi: false,
      // toDate is exclusive.
      fromDate: istDate(end - days * DAY), toDate: istDate(end + DAY),
    }, 'data');
    return dedupe(this.toBars(body, c, '1d'));
  }

  private toBars(raw: Bars & { data?: Bars }, c: DhanContract, base: Timeframe): Candle[] {
    const b = raw && Array.isArray(raw.data?.timestamp) ? raw.data! : raw;
    if (!b || !Array.isArray(b.timestamp)) {
      // Dhan answers {} (or empty arrays) for ranges with no trades.
      if (b && typeof b === 'object' && !('timestamp' in b)) return [];
      throw new ProviderUnavailableError('Unexpected Dhan candle response');
    }
    const p = c.pricePrecision;
    const now = this.now();
    const out: Candle[] = [];
    b.timestamp.forEach((t, i) => {
      const [o, h, l, cl] = [b.open?.[i], b.high?.[i], b.low?.[i], b.close?.[i]];
      if (![t, o, h, l, cl].every(v => typeof v === 'number' && Number.isFinite(v))) return;
      const at = t < 1e11 ? t * 1000 : t;
      const openTime = bucketStart(at, base);
      const closeTime = nextBucketStart(at, base) - 1;
      out.push({
        openTime, closeTime,
        open: price(o, p), high: price(h, p), low: price(l, p), close: price(cl, p),
        volume: count(b.volume?.[i]), quoteVolume: null, trades: null, isClosed: closeTime < now,
      });
    });
    return out;
  }

  private now() { return (this.options.now ?? Date.now)(); }
}

function dedupe(bars: Candle[]) {
  const byTime = new Map(bars.map(b => [b.openTime, b]));
  return [...byTime.values()].sort((a, b) => a.openTime - b.openTime);
}
