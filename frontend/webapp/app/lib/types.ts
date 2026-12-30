/** Candle timeframes the backend serves (`elysia-backend` TIMEFRAMES, minus 1M). */
export type Interval = "1m" | "5m" | "15m" | "30m" | "1h" | "4h" | "1d" | "1w";

export type Side = "buy" | "sell";

export type OrderType = "market" | "limit" | "stop" | "stop-limit";
export type PaperExchange = "BINANCE" | "FOREX";
export type TimeInForce = "GTC" | "DAY" | "GTD" | "IOC" | "FOK";

export interface PaperAccountSettings {
  accountType: "STANDARD" | "RAW";
  forexLeverage: number;
  cryptoLeverage: number;
}

export interface ChallengeRules {
  profitTargetPct: number;
  maxDailyLossPct: number;
  maxTotalLossPct: number;
  /** The daily limit fails the challenge (also when absent) or only stops new trades for the day. */
  dailyLimitAction?: "FAIL" | "PAUSE";
}

/** A prop firm challenge as the server judges it; money in the account's currency. */
export interface Challenge extends ChallengeRules {
  status: "ACTIVE" | "PASSED" | "FAILED";
  reason?: "PROFIT_TARGET" | "DAILY_LOSS" | "MAX_LOSS";
  targetBalance: string;
  maxLossEquity: string;
  dailyLossEquity: string;
  /** Equity the trading day started with, and when that day ends (unix ms). */
  dayStartEquity: string;
  dayEnd: number;
  endedAt?: string;
  pausedUntil?: number;
  record?: { peakBalance: string; peakEquity: string; dayWorstLoss: string; worstDailyLoss: string };
}

export type OrderStatus = "open" | "filled" | "canceled" | "rejected" | "expired";

export interface Candle {
  /** Open time, unix milliseconds. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** 24h spot statistics for one pair. */
export interface Ticker {
  symbol: string;
  last: number;
  change24h: number;
  changePct24h: number;
  open24h: number;
  high24h: number;
  low24h: number;
  /** Base-asset volume. */
  volume24h: number;
  /** Quote-asset (USDT) volume. */
  quoteVolume24h: number;
  bid: number;
  ask: number;
  /** Exchange time of the update, unix milliseconds (0 when unknown). */
  time: number;
  /** Decimals the price is quoted with. */
  pricePrecision: number;
}

export interface Order {
  exchange?: string;
  stopPrice?: number | null;
  stopLoss?: number | null;
  takeProfit?: number | null;
  trailingDistance?: number | null;
  expiresAt?: string | null;
  parentOrderId?: string | null;
  triggeredAt?: string | null;
  reduceOnly?: boolean;
  id: string;
  symbol: string;
  side: Side;
  type: OrderType;
  /** Limit price for limit orders, trigger price for stop orders. */
  price: number | null;
  size: number;
  filledSize: number;
  avgFillPrice: number | null;
  commission: number;
  status: OrderStatus;
  /** Status as the backend reports it (PENDING, OPEN, PARTIALLY_FILLED, …). */
  rawStatus: string;
  rejectReason: string | null;
  /** MANUAL, STRATEGY, PROTECTIVE, … */
  source: string;
  cancellable: boolean;
  createdAt: number;
  updatedAt: number;
  /** When the order filled completely; null or absent while any of it is unfilled. */
  filledAt?: number | null;
}

export interface Fill {
  exchange?: string;
  id: string;
  orderId: string;
  symbol: string;
  side: Side;
  price: number;
  size: number;
  time: number;
}

export interface Position {
  exchange?: string;
  quoteAsset?: string;
  conversionRate?: number | null;
  leverage?: number;
  swap?: number | null;
  stopLoss?: number | null;
  takeProfit?: number | null;
  trailingDistance?: number | null;
  openedAt?: number | null;
  id: string;
  symbol: string;
  side: "long" | "short";
  size: number;
  entryPrice: number;
  markPrice: number | null;
  unrealizedPnl: number | null;
  unrealizedPnlPct: number | null;
  collateral: number;
}

/** The paper account the terminal trades on, valued at current prices. */
export interface Account extends Partial<PaperAccountSettings> {
  name?: string;
  status?: string;
  limits?: { openOrders: number; maxOpenOrders: number; openPositions: number; maxOpenPositions: number };
  currency?: string;
  usedMargin?: number | null;
  marginEquity?: number | null;
  marginLevel?: number | null;
  marginCallAt?: string | null;
  totalSwap?: number | null;
  challenge?: Challenge | null;
  id: string;
  startingBalance: number;
  /** Cash: the starting balance plus everything closed trades and costs added to it. */
  cashBalance: number;
  /** Free margin available for new orders. */
  available: number;
  reserved: number;
  /** Null when some position has no current price. */
  equity: number | null;
  realizedPnl: number;
  unrealizedPnl: number | null;
  todayPnl?: number | null;
  totalPnl: number | null;
  totalPnlPct: number | null;
  fees: number;
  positions: Position[];
}

export interface PlaceOrderInput {
  exchange?: PaperExchange;
  reduceOnly?: boolean;
  timeInForce?: TimeInForce;
  expiresAt?: string;
  stopLoss?: string;
  takeProfit?: string;
  trailingDistance?: string;
  side: Side;
  type: OrderType;
  /** Base-asset quantity as a decimal string. */
  quantity: string;
  /** Limit price (limit orders). */
  price?: string;
  /** Trigger price (stop orders). */
  stopPrice?: string;
}
