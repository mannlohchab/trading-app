import type { MarketType, Timeframe } from './market-options';

/** Exact decimal as a string (e.g. "73886.01"). Never convert prices or sizes to JS numbers for math. */
export type Decimal = string;

export type Instrument = {
  exchange: string;
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  marketType: MarketType;
  pricePrecision: number | null;
  quantityPrecision: number | null;
  tickSize: Decimal | null;
  stepSize: Decimal | null;
  isActive: boolean;
  /** Exchange-specific extras (min order size, min notional, ...). */
  metadata: Record<string, unknown>;
};

/** Rolling 24-hour statistics. */
export type Ticker = {
  exchange: string;
  symbol: string;
  lastPrice: Decimal;
  priceChange: Decimal;
  priceChangePercent: Decimal;
  openPrice: Decimal;
  highPrice: Decimal;
  lowPrice: Decimal;
  volume: Decimal;
  quoteVolume: Decimal;
  bidPrice: Decimal | null;
  askPrice: Decimal | null;
  /** Running volume count for sources without a 24h volume (forex): only its increase means anything. */
  volumeCounter?: number;
  /** Unix ms of the statistics. */
  time: number;
};

/** Times are Unix milliseconds; `closeTime` is the last millisecond of the candle. */
export type Candle = {
  openTime: number;
  closeTime: number;
  open: Decimal;
  high: Decimal;
  low: Decimal;
  close: Decimal;
  volume: Decimal;
  quoteVolume: Decimal | null;
  trades: number | null;
  isClosed: boolean;
};

/** One price level of the order book: [price, quantity]. */
export type DepthLevel = [Decimal, Decimal];

/** Top-of-book snapshot (best levels first). */
export type Depth = {
  exchange: string;
  symbol: string;
  bids: DepthLevel[];
  asks: DepthLevel[];
  /** Unix ms the snapshot was received. */
  time: number;
};

/** A public trade print. */
export type Trade = {
  exchange: string;
  symbol: string;
  id: number;
  price: Decimal;
  quantity: Decimal;
  /** True when the buyer was the maker (the trade hit the bid). */
  isBuyerMaker: boolean;
  /** Unix ms of the trade. */
  time: number;
};

export type TickerTopic = { kind: 'ticker'; exchange: string; symbol: string };
export type CandleTopic = { kind: 'candles'; exchange: string; symbol: string; timeframe: Timeframe };
export type DepthTopic = { kind: 'depth'; exchange: string; symbol: string };
export type TradesTopic = { kind: 'trades'; exchange: string; symbol: string };
/** A live-data channel a client can subscribe to. */
export type Topic = TickerTopic | CandleTopic | DepthTopic | TradesTopic;
