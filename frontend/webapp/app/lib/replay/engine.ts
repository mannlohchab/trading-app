// The replay simulator: positions, resting orders and what each new candle does to them. Pure
// functions over plain data, so the rules are unit tested without a chart or a server.
//
// Times: everything that happens inside a candle is stamped with that candle's close time (the moment
// the replay has reached once the candle is revealed). A market order fills at the last revealed
// close, which is the price on screen.
//
// A candle only says where the price went, not in which order, so where the order matters the
// simulator takes the cautious reading:
//  - a stop loss and a take profit inside the same candle: the stop loss is hit;
//  - a limit order filled in a candle: its take profit counts in that candle only if the candle also
//    closes beyond it (the candle's favourable extreme may have come before the fill);
//  - a candle that opens beyond a stop loss or a stop order fills at the open (a gap), and one that
//    opens beyond a take profit or a limit order fills at the better open price.
import type { Interval } from "../types";

export type Side = "long" | "short";
export type OrderKind = "market" | "limit" | "stop";
export type ExitReason = "TP" | "SL" | "MANUAL" | "END";

export interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface ReplayPosition {
  id: string;
  side: Side;
  /** Units of the base asset. */
  quantity: number;
  entryPrice: number;
  entryTime: number;
  stopLoss: number | null;
  takeProfit: number | null;
  /** The stop the position was opened with: the planned risk its R multiple is measured against. */
  initialStop: number | null;
  orderType: OrderKind;
  timeframe: Interval;
  /** Furthest the price has gone against / in favour of the position, as a price distance. */
  mae: number;
  mfe: number;
}

export interface PendingOrder {
  id: string;
  side: Side;
  type: "limit" | "stop";
  price: number;
  quantity: number;
  stopLoss: number | null;
  takeProfit: number | null;
  createdTime: number;
  timeframe: Interval;
}

export interface ClosedTrade {
  clientId: string;
  side: Side;
  orderType: OrderKind;
  timeframe: Interval;
  quantity: number;
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  exitPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  /** In the account currency. */
  pnl: number;
  rMultiple: number | null;
  mae: number | null;
  mfe: number | null;
  exitReason: ExitReason;
}

export interface EngineState {
  positions: ReplayPosition[];
  orders: PendingOrder[];
  /** The replay cannot be rewound to before this moment (the last order, fill or close). */
  lockTime: number | null;
}

export const EMPTY_ENGINE: EngineState = { positions: [], orders: [], lockTime: null };

/** Quote → account currency rate for a P&L realized at `price`. */
export type RateFor = (price: number) => number;

const dir = (side: Side) => (side === "long" ? 1 : -1);

export const newId = (prefix: string) => `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** Profit of `quantity` from `entry` to `exit`, in the account currency. */
export function pnlOf(side: Side, quantity: number, entry: number, exit: number, rate: number): number {
  return (exit - entry) * dir(side) * quantity * rate;
}

export function unrealizedPnl(position: ReplayPosition, price: number, rate: RateFor): number {
  return pnlOf(position.side, position.quantity, position.entryPrice, price, rate(price));
}

/** Balance plus the open positions marked at `price`. */
export function equityOf(balance: number, positions: ReplayPosition[], price: number, rate: RateFor): number {
  return positions.reduce((sum, p) => sum + unrealizedPnl(p, price, rate), balance);
}

/** Profit in multiples of the planned risk (the distance to the first stop). */
export function rMultipleOf(position: Pick<ReplayPosition, "side" | "entryPrice" | "initialStop">, exit: number): number | null {
  if (position.initialStop === null) return null;
  const risk = Math.abs(position.entryPrice - position.initialStop);
  if (!(risk > 0)) return null;
  return ((exit - position.entryPrice) * dir(position.side)) / risk;
}

/** Units to trade so that being stopped out loses `riskPct` percent of the balance. */
export function quantityForRisk(input: { balance: number; riskPct: number; entry: number; stop: number; rate: number }): number {
  const perUnit = Math.abs(input.entry - input.stop) * input.rate;
  if (!(perUnit > 0) || !(input.balance > 0) || !(input.riskPct > 0)) return 0;
  return (input.balance * input.riskPct) / 100 / perUnit;
}

// ---- Validation ------------------------------------------------------------------------------------

export interface OrderDraft {
  side: Side;
  type: OrderKind;
  /** Entry price: the current price for a market order. */
  price: number;
  quantity: number;
  stopLoss: number | null;
  takeProfit: number | null;
}

/** Why an order cannot be placed with the price at `current`, or null when it can. */
export function orderProblem(draft: OrderDraft, current: number): string | null {
  const { side, type, price, quantity, stopLoss, takeProfit } = draft;
  if (!(current > 0)) return "There is no price yet.";
  if (!Number.isFinite(quantity) || quantity <= 0) return "Enter a size above zero.";
  if (!Number.isFinite(price) || price <= 0) return "Enter an entry price.";
  const long = side === "long";
  if (type === "limit" && (long ? price >= current : price <= current)) {
    return long ? "A buy limit must be below the current price." : "A sell limit must be above the current price.";
  }
  if (type === "stop" && (long ? price <= current : price >= current)) {
    return long ? "A buy stop must be above the current price." : "A sell stop must be below the current price.";
  }
  if (stopLoss !== null) {
    if (!Number.isFinite(stopLoss) || stopLoss <= 0) return "Enter a valid stop loss.";
    if (long ? stopLoss >= price : stopLoss <= price) return long ? "The stop loss of a buy must be below the entry." : "The stop loss of a sell must be above the entry.";
  }
  if (takeProfit !== null) {
    if (!Number.isFinite(takeProfit) || takeProfit <= 0) return "Enter a valid take profit.";
    if (long ? takeProfit <= price : takeProfit >= price) return long ? "The take profit of a buy must be above the entry." : "The take profit of a sell must be below the entry.";
  }
  return null;
}

/** Why an open position's stop or target cannot move there, with the price at `current`. */
export function protectionProblem(side: Side, levels: { stopLoss: number | null; takeProfit: number | null }, current: number): string | null {
  const long = side === "long";
  const { stopLoss, takeProfit } = levels;
  if (stopLoss !== null) {
    if (!Number.isFinite(stopLoss) || stopLoss <= 0) return "Enter a valid stop loss.";
    if (long ? stopLoss >= current : stopLoss <= current) return long ? "The stop loss must stay below the current price." : "The stop loss must stay above the current price.";
  }
  if (takeProfit !== null) {
    if (!Number.isFinite(takeProfit) || takeProfit <= 0) return "Enter a valid take profit.";
    if (long ? takeProfit <= current : takeProfit >= current) return long ? "The take profit must stay above the current price." : "The take profit must stay below the current price.";
  }
  return null;
}

// ---- Actions ---------------------------------------------------------------------------------------

/** Opens a position at `price` (the last revealed close) at the replay's current moment. */
export function openMarket(
  state: EngineState,
  input: { id?: string; side: Side; quantity: number; price: number; time: number; stopLoss: number | null; takeProfit: number | null; timeframe: Interval },
): EngineState {
  const position: ReplayPosition = {
    id: input.id ?? newId("p"),
    side: input.side,
    quantity: input.quantity,
    entryPrice: input.price,
    entryTime: input.time,
    stopLoss: input.stopLoss,
    takeProfit: input.takeProfit,
    initialStop: input.stopLoss,
    orderType: "market",
    timeframe: input.timeframe,
    mae: 0,
    mfe: 0,
  };
  return { ...state, positions: [...state.positions, position], lockTime: input.time };
}

export function placePending(
  state: EngineState,
  input: { id?: string; side: Side; type: "limit" | "stop"; price: number; quantity: number; time: number; stopLoss: number | null; takeProfit: number | null; timeframe: Interval },
): EngineState {
  const order: PendingOrder = {
    id: input.id ?? newId("o"),
    side: input.side,
    type: input.type,
    price: input.price,
    quantity: input.quantity,
    stopLoss: input.stopLoss,
    takeProfit: input.takeProfit,
    createdTime: input.time,
    timeframe: input.timeframe,
  };
  return { ...state, orders: [...state.orders, order], lockTime: input.time };
}

export function cancelOrder(state: EngineState, id: string): EngineState {
  return { ...state, orders: state.orders.filter((o) => o.id !== id) };
}

export function modifyOrder(state: EngineState, id: string, patch: Partial<Pick<PendingOrder, "price" | "stopLoss" | "takeProfit" | "quantity">>): EngineState {
  return { ...state, orders: state.orders.map((o) => (o.id === id ? { ...o, ...patch } : o)) };
}

/** Moves a position's stop loss and/or take profit. Setting the first stop also sets the planned risk. */
export function modifyPosition(state: EngineState, id: string, patch: { stopLoss?: number | null; takeProfit?: number | null }): EngineState {
  return {
    ...state,
    positions: state.positions.map((p) => {
      if (p.id !== id) return p;
      const next = { ...p, ...patch };
      if (p.initialStop === null && patch.stopLoss != null && (p.side === "long" ? patch.stopLoss < p.entryPrice : patch.stopLoss > p.entryPrice)) {
        next.initialStop = patch.stopLoss;
      }
      return next;
    }),
  };
}

function closedTrade(position: ReplayPosition, quantity: number, exitPrice: number, exitTime: number, exitReason: ExitReason, rate: RateFor, clientId: string): ClosedTrade {
  return {
    clientId,
    side: position.side,
    orderType: position.orderType,
    timeframe: position.timeframe,
    quantity,
    entryTime: position.entryTime,
    exitTime,
    entryPrice: position.entryPrice,
    exitPrice,
    stopLoss: position.initialStop ?? position.stopLoss,
    takeProfit: position.takeProfit,
    pnl: pnlOf(position.side, quantity, position.entryPrice, exitPrice, rate(exitPrice)),
    rMultiple: rMultipleOf(position, exitPrice),
    mae: position.mae,
    mfe: position.mfe,
    exitReason,
  };
}

/**
 * Closes a position, or `fraction` of it (0–1), at `price`. A partial close leaves the rest open and
 * is its own closed trade.
 */
export function closePosition(
  state: EngineState,
  id: string,
  input: { price: number; time: number; rate: RateFor; fraction?: number; reason?: ExitReason },
): { state: EngineState; closed: ClosedTrade | null } {
  const position = state.positions.find((p) => p.id === id);
  if (!position) return { state, closed: null };
  const fraction = Math.min(1, Math.max(0, input.fraction ?? 1));
  if (!(fraction > 0)) return { state, closed: null };
  const whole = fraction >= 1;
  const quantity = whole ? position.quantity : position.quantity * fraction;
  // A partial close gets its own id; the last piece keeps the position's.
  const closed = closedTrade(position, quantity, input.price, input.time, input.reason ?? "MANUAL", input.rate, whole ? position.id : newId(`${position.id.slice(0, 20)}-`));
  const positions = whole
    ? state.positions.filter((p) => p.id !== id)
    : state.positions.map((p) => (p.id === id ? { ...p, quantity: p.quantity - quantity } : p));
  return { state: { ...state, positions, lockTime: input.time }, closed };
}

// ---- Advancing one candle --------------------------------------------------------------------------

/** The price a resting order fills at in `bar`, or null when the bar does not reach it. */
export function fillPrice(order: Pick<PendingOrder, "side" | "type" | "price">, bar: Bar): number | null {
  const buy = order.side === "long";
  // A buy limit and a sell stop fill as the price comes down to them; the other two as it rises.
  const fromAbove = (buy && order.type === "limit") || (!buy && order.type === "stop");
  if (fromAbove) {
    if (bar.low > order.price) return null;
    // Opened at or through the level: a limit gets the better open, a stop the worse one.
    return Math.min(order.price, bar.open);
  }
  if (bar.high < order.price) return null;
  return Math.max(order.price, bar.open);
}

/** Where a position exits in `bar`, if it does. `entryBar` is the candle a resting order filled in. */
function exitIn(position: ReplayPosition, bar: Bar, entryBar: boolean): { price: number; reason: "SL" | "TP" } | null {
  const long = position.side === "long";
  const { stopLoss, takeProfit } = position;
  const slHit = stopLoss !== null && (long ? bar.low <= stopLoss : bar.high >= stopLoss);
  let tpHit = takeProfit !== null && (long ? bar.high >= takeProfit : bar.low <= takeProfit);
  // A limit order fills against the move, so the favourable extreme may have come before the fill.
  if (tpHit && entryBar && position.orderType === "limit") tpHit = long ? bar.close >= takeProfit! : bar.close <= takeProfit!;
  if (slHit) {
    // A fill that gapped past its own stop is out at once, at the fill price.
    if (entryBar) return { price: long ? Math.min(stopLoss!, position.entryPrice) : Math.max(stopLoss!, position.entryPrice), reason: "SL" };
    return { price: long ? Math.min(stopLoss!, bar.open) : Math.max(stopLoss!, bar.open), reason: "SL" };
  }
  if (tpHit) {
    if (entryBar) return { price: long ? Math.max(takeProfit!, position.entryPrice) : Math.min(takeProfit!, position.entryPrice), reason: "TP" };
    return { price: long ? Math.max(takeProfit!, bar.open) : Math.min(takeProfit!, bar.open), reason: "TP" };
  }
  return null;
}

/** Updates the excursions with what `bar` certainly did to the position. */
function withExcursions(position: ReplayPosition, bar: Bar, entryBar: boolean, exit: { price: number; reason: "SL" | "TP" } | null): ReplayPosition {
  const long = position.side === "long";
  const entry = position.entryPrice;
  const against = (price: number) => Math.max(0, long ? entry - price : price - entry);
  const inFavour = (price: number) => Math.max(0, long ? price - entry : entry - price);
  let mae = position.mae;
  let mfe = position.mfe;
  if (exit) {
    // What came after the exit was not experienced; the exit itself was.
    mae = Math.max(mae, against(exit.price));
    mfe = Math.max(mfe, inFavour(exit.price));
  } else if (entryBar) {
    // Only the side the fill was travelling towards is certain; the other is known at the close.
    const continued = position.orderType === "limit" ? against(long ? bar.low : bar.high) : inFavour(long ? bar.high : bar.low);
    if (position.orderType === "limit") mae = Math.max(mae, continued);
    else mfe = Math.max(mfe, continued);
    mae = Math.max(mae, against(bar.close));
    mfe = Math.max(mfe, inFavour(bar.close));
  } else {
    mae = Math.max(mae, against(long ? bar.low : bar.high));
    mfe = Math.max(mfe, inFavour(long ? bar.high : bar.low));
  }
  return mae === position.mae && mfe === position.mfe ? position : { ...position, mae, mfe };
}

export interface AdvanceResult {
  state: EngineState;
  /** Trades closed by this candle (stops and targets). */
  closed: ClosedTrade[];
  /** Resting orders this candle filled. */
  filled: { order: PendingOrder; position: ReplayPosition }[];
}

/**
 * Reveals one candle: resting orders fill, stops and targets are hit. `closeTime` is the moment the
 * replay has reached once the candle is complete; everything in it is stamped with that time.
 */
export function advance(state: EngineState, bar: Bar, closeTime: number, rate: RateFor): AdvanceResult {
  const closed: ClosedTrade[] = [];
  const filled: AdvanceResult["filled"] = [];
  const positions: ReplayPosition[] = [];
  let lockTime = state.lockTime;

  const settle = (position: ReplayPosition, entryBar: boolean) => {
    const exit = exitIn(position, bar, entryBar);
    const tracked = withExcursions(position, bar, entryBar, exit);
    if (exit) {
      closed.push(closedTrade(tracked, tracked.quantity, exit.price, closeTime, exit.reason, rate, tracked.id));
      lockTime = closeTime;
    } else {
      positions.push(tracked);
    }
  };

  for (const position of state.positions) settle(position, false);

  const orders: PendingOrder[] = [];
  for (const order of state.orders) {
    const price = fillPrice(order, bar);
    if (price === null) {
      orders.push(order);
      continue;
    }
    const position: ReplayPosition = {
      id: order.id,
      side: order.side,
      quantity: order.quantity,
      entryPrice: price,
      entryTime: closeTime,
      stopLoss: order.stopLoss,
      takeProfit: order.takeProfit,
      initialStop: order.stopLoss,
      orderType: order.type,
      timeframe: order.timeframe,
      mae: 0,
      mfe: 0,
    };
    filled.push({ order, position });
    lockTime = closeTime;
    settle(position, true);
  }

  if (!closed.length && !filled.length && positions.every((p, i) => p === state.positions[i])) return { state, closed, filled };
  return { state: { positions, orders, lockTime }, closed, filled };
}
