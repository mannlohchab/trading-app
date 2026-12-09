// Translation between our market data and the shapes the MWS Charts terminal expects. Pure functions:
// no framework, database or I/O.
//
// The terminal names an instrument by a key "<EXCH>:<token>". We use our own exchange and symbol as
// the token (NSE:RELIANCE, BINANCE:BTCUSDT), except that our FOREX exchange is shown as FX: the
// terminal treats FX as a 24x7 market and would otherwise bucket forex bars on NSE session hours.
import type { Timeframe } from '../../market/domain/market-options';
import type { Instrument, Ticker } from '../../market/domain/types';

const TO_MWS_EXCHANGE: Record<string, string> = { FOREX: 'FX' };
const FROM_MWS_EXCHANGE: Record<string, string> = { FX: 'FOREX' };

export const mwsExchange = (exchange: string) => TO_MWS_EXCHANGE[exchange] ?? exchange;
export const ourExchange = (mwsExch: string) => FROM_MWS_EXCHANGE[mwsExch.toUpperCase()] ?? mwsExch.toUpperCase();
export const mwsKey = (exchange: string, symbol: string) => `${mwsExchange(exchange)}:${symbol}`;

/** "NSE:RELIANCE" → { exchange: "NSE", symbol: "RELIANCE" }; null when it is not a key. */
export function parseMwsKey(key: string): { exchange: string; symbol: string } | null {
  const match = /^([A-Za-z0-9_]{2,30}):([A-Za-z0-9]{2,30})$/.exec(key.trim());
  return match ? { exchange: ourExchange(match[1]!), symbol: match[2]!.toUpperCase() } : null;
}

/** The terminal's interval names (1H, 1D, ...) → ours. Intervals we cannot serve map to null. */
const TIMEFRAMES: Record<string, Timeframe> = {
  '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1H': '1h', '4H': '4h', '1D': '1d', '1W': '1w', '1M': '1M',
};
export const ourTimeframe = (mwsTf: string): Timeframe | null => TIMEFRAMES[mwsTf] ?? null;
export const SUPPORTED_MWS_TIMEFRAMES = Object.keys(TIMEFRAMES);

const num = (value: string | null | undefined) => (value == null || value === '' ? null : Number(value));

/** The terminal's instrument type. */
function mwsType(i: Instrument) {
  if (i.exchange === 'NSE') return i.metadata.index ? 'INDEX' : 'EQ';
  if (i.exchange === 'FOREX' || i.marketType === 'FOREX') return 'FOREX';
  return 'CRYPTO';
}

function mwsName(i: Instrument) {
  if (i.exchange === 'NSE') return typeof i.metadata.name === 'string' ? i.metadata.name : i.symbol;
  return `${i.baseAsset} / ${i.quoteAsset}`;
}

export type MwsInstrument = {
  key: string; exch: string; token: string; symbol: string; display: string; name: string; type: string;
  expiry: null; strike: null; option: null; lot: number; tick: number; step: number | null; itype: string;
};

export function toMwsInstrument(i: Instrument): MwsInstrument {
  const tick = num(i.tickSize);
  return {
    key: mwsKey(i.exchange, i.symbol),
    exch: mwsExchange(i.exchange),
    token: i.symbol,
    symbol: i.symbol,
    display: i.symbol,
    name: mwsName(i),
    type: mwsType(i),
    expiry: null,
    strike: null,
    option: null,
    lot: 1,
    tick: tick && tick > 0 ? tick : 10 ** -(i.pricePrecision ?? 2),
    step: num(i.stepSize),
    itype: '',
  };
}

/** A quote row as GET /api/quote returns it. Our tickers are 24-hour statistics, as MWS's own Binance quotes are. */
export function toMwsQuote(t: Ticker) {
  const ltp = Number(t.lastPrice), open = Number(t.openPrice);
  const bid = num(t.bidPrice), ask = num(t.askPrice);
  return {
    key: mwsKey(t.exchange, t.symbol),
    symbol: t.symbol,
    ltp,
    open,
    high: Number(t.highPrice),
    low: Number(t.lowPrice),
    close: open,
    chg: Number(t.priceChange),
    chgp: Number(t.priceChangePercent),
    vol: Number(t.volume),
    depth: {
      buy: bid == null ? [] : [{ price: bid, qty: null, orders: null }],
      sell: ask == null ? [] : [{ price: ask, qty: null, orders: null }],
    },
    exch_time: new Date(t.time).toISOString(),
  };
}

/** A live tick as the terminal's WebSocket expects it. `t` and `rx` are Unix seconds. */
export function toMwsTick(t: Ticker, receivedAtMs: number) {
  const quote = toMwsQuote(t);
  return {
    key: quote.key,
    mode: 'FULL',
    t: t.time / 1000,
    rx: receivedAtMs / 1000,
    ltp: quote.ltp,
    open: quote.open,
    high: quote.high,
    low: quote.low,
    close: quote.close,
    vol: quote.vol,
    chg: quote.chg,
    chgp: quote.chgp,
    ...(quote.depth.buy[0] ? { bid: quote.depth.buy[0].price } : {}),
    ...(quote.depth.sell[0] ? { ask: quote.depth.sell[0].price } : {}),
  };
}

/** [time (s), open, high, low, close, volume] as the terminal's history bars. */
export const toMwsBar = (c: { openTime: number; open: string; high: string; low: string; close: string; volume: string }) =>
  [c.openTime / 1000, Number(c.open), Number(c.high), Number(c.low), Number(c.close), Number(c.volume)] as const;
