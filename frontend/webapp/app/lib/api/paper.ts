import type { Account, Challenge, ChallengeRules, Fill, Order, OrderStatus, OrderType, PaperAccountSettings, PaperExchange, PlaceOrderInput, Position, Side } from "../types";
import { ApiError, apiFetch } from "./client";
import { closePosition as closePaperPosition } from "./paper-orders";

export type PaperAccount = Partial<PaperAccountSettings> & { id: string; name: string; status: string; currency: string; cashBalance?: string; availableBalance?: string; createdAt?: string; challenge?: Challenge | null };

type Decimal = string | number;

export interface PaperInstrument {
  tickSize: string;
  quantityStep: string;
  minQuantity: Decimal;
  minNotional: Decimal;
  contractSize: Decimal | null;
  pipSize: Decimal | null;
  conversionRate: Decimal | null;
  leverage: number;
  commissionPercent: Decimal;
  commissionPerLot: Decimal;
  slippageBps: number;
  marketOpen: boolean;
  baseAsset: string;
  quoteAsset: string;
  accountCurrency: string;
  typicalSpread?: Decimal | null;
  maxQuantity?: Decimal | null;
  nextOpen?: string | null;
  swapLong?: Decimal | null;
  swapShort?: Decimal | null;
  swapDailyPercent?: Decimal | null;
}

type BackendPosition = {
  id: string; exchange: string; symbol: string; side: "LONG" | "SHORT"; status: string;
  quantity: string; averageEntryPrice: string; collateral: string; markPrice: string | null;
  unrealizedPnl: string | null; exposure: string;
  leverage?: number; swap?: Decimal | null;
  quoteAsset?: string; conversionRate?: Decimal | null;
  stopLoss?: Decimal | null; takeProfit?: Decimal | null; trailingDistance?: Decimal | null;
  openedAt?: string | null;
};
type BackendPortfolio = Partial<PaperAccountSettings> & Pick<Account, "name" | "status" | "limits"> & {
  currency?: string; usedMargin?: Decimal; marginEquity?: Decimal; marginLevel?: Decimal | null;
  marginCallAt?: string | null; totalSwap?: Decimal | null;
  challenge?: Challenge | null;
  accountId: string; initialBalance: string; cashBalance: string; availableBalance: string;
  reservedBalance: string; totalEquity: string; realizedPnl: string; unrealizedPnl: string;
  totalFees: string; todayPnl?: string | null; netPnl: string; returnPercent: string; openPositions: BackendPosition[];
  unpricedSymbols: string[];
};
type BackendOrder = {
  id: string; exchange: string; symbol: string; side: "BUY" | "SELL"; type: string;
  quantity: string; price: string | null; stopPrice: string | null; status: string;
  filledQuantity: string; averageFillPrice: string | null; commission: string; source: string;
  rejectReason: string | null; createdAt: string; filledAt: string | null; updatedAt?: string | null;
  stopLoss?: Decimal | null; takeProfit?: Decimal | null; trailingDistance?: Decimal | null;
  expiresAt?: string | null; parentOrderId?: string | null;
  triggeredAt?: string | null; reduceOnly?: boolean;
};

/** Mirrors the backend's reservation: 0.1% commission, plus a 2% price buffer on market and stop-market orders. */
export const COMMISSION_RATE = 0.001;
export const MARKET_BUFFER = 0.02;
/** Paper money is held in USDT and shown as USD (they count 1:1); other currencies keep their name. */
export const moneyUnit = (currency: string | null | undefined) => (!currency || currency === "USDT" ? "USD" : currency);
/** Starting virtual balance of the account created on first use (USDT). */
export const STARTING_BALANCE = "100000";
/** What the backend accepts for a new account's balance and for leverage. */
export const BALANCE_LIMITS = { min: 500, max: 100_000 };
export const LEVERAGE_LIMITS = { forex: 1000, crypto: 100 };

const n = (value: Decimal | null | undefined) => (value == null ? null : Number(value));
const time = (value: string | null | undefined) => (value ? new Date(value).getTime() : 0);

let accountRequest: { userId: string; promise: Promise<string> } | null = null;

export const MAX_PAPER_ACCOUNTS = 10;

export function nextAccountName(accounts: Pick<PaperAccount, "name">[]): string {
  const taken = new Set(accounts.map((a) => a.name.trim().toLowerCase()));
  let n = accounts.length + 1;
  while (taken.has(`account ${n}`)) n++;
  return `Account ${n}`;
}

/** The user's open accounts, oldest first: the first one made is the primary account. Closed ones are left out. */
export function openAccounts(accounts: PaperAccount[]): PaperAccount[] {
  return accounts
    .filter((a) => a.status !== "CLOSED")
    .sort((a, b) => time(a.createdAt) - time(b.createdAt));
}

/** The account to trade on: the one picked before if it is still open, else the first active one, else a paused one. */
export function startingAccount(accounts: PaperAccount[], picked: string | null): PaperAccount | undefined {
  return accounts.find((a) => a.id === picked) ?? accounts.find((a) => a.status === "ACTIVE") ?? accounts[0];
}

/** The id of the paper account in use, opening the first account when there is none. One request per user at a time. */
export function paperAccountId(userId: string): Promise<string> {
  if (accountRequest?.userId === userId) return accountRequest.promise;
  const promise = (async () => {
    const account = startingAccount(await listPaperAccounts(), savedPaperAccount(userId));
    if (account) return account.id;
    const created = await apiFetch<PaperAccount>("/api/v1/paper/accounts", {
      method: "POST",
      body: { name: "Main", initialBalance: STARTING_BALANCE },
    });
    return created.id;
  })();
  accountRequest = { userId, promise };
  promise.catch(() => {
    if (accountRequest?.promise === promise) accountRequest = null;
  });
  return promise;
}

const accountKey = (userId: string) => `paper.active-account.${userId}`;

export function savedPaperAccount(userId: string) {
  try {
    return window.localStorage.getItem(accountKey(userId));
  } catch {
    return null;
  }
}

export function selectPaperAccount(userId: string, accountId: string) {
  accountRequest = { userId, promise: Promise.resolve(accountId) };
  try {
    window.localStorage.setItem(accountKey(userId), accountId);
  } catch {
    // The selection still applies for this session.
  }
}

/** The user's open paper accounts, primary first. */
export async function listPaperAccounts(signal?: AbortSignal): Promise<PaperAccount[]> {
  const { accounts } = await apiFetch<{ accounts: PaperAccount[] }>("/api/v1/paper/accounts?limit=200", { signal });
  return openAccounts(accounts);
}

export function createPaperAccount(name: string, initialBalance: string, settings: PaperAccountSettings, challenge?: ChallengeRules): Promise<PaperAccount> {
  return apiFetch("/api/v1/paper/accounts", {
    method: "POST",
    body: { name, initialBalance, ...settings, ...(challenge && { challenge }) },
  });
}

export function updatePaperAccount(accountId: string, settings: Partial<PaperAccountSettings>): Promise<PaperAccount> {
  return apiFetch(`/api/v1/paper/accounts/${encodeURIComponent(accountId)}`, { method: "PATCH", body: settings });
}

/** Closes an account for good. The server refuses while it has open positions, orders or running strategies. */
export async function closePaperAccount(accountId: string): Promise<void> {
  try {
    await apiFetch(`/api/v1/paper/accounts/${encodeURIComponent(accountId)}`, { method: "PATCH", body: { status: "CLOSED" } });
  } catch (err) {
    if (err instanceof ApiError && err.code === "ACCOUNT_NOT_EMPTY") {
      throw new ApiError(err.status, "This account still has open positions, open orders or a running strategy. Close positions, cancel orders and stop strategies before deleting it.", err.code, err.fields, err.details);
    }
    throw err;
  }
}

export function fetchPaperInstrument(accountId: string, symbol: string, exchange: PaperExchange, signal?: AbortSignal) {
  const query = new URLSearchParams({ accountId, exchange });
  return apiFetch<PaperInstrument>(`/api/v1/paper/instruments/${encodeURIComponent(symbol)}?${query}`, { signal });
}

/** Forget the cached account, e.g. on sign-out. */
export function resetPaperAccount() {
  accountRequest = null;
}

function toPosition(p: BackendPosition): Position {
  const unrealized = n(p.unrealizedPnl);
  const collateral = Number(p.collateral);
  return {
    id: p.id,
    symbol: p.symbol,
    side: p.side === "SHORT" ? "short" : "long",
    size: Number(p.quantity),
    entryPrice: Number(p.averageEntryPrice),
    quoteAsset: p.quoteAsset,
    conversionRate: n(p.conversionRate),
    markPrice: n(p.markPrice),
    unrealizedPnl: unrealized,
    unrealizedPnlPct: unrealized === null || collateral <= 0 ? null : (unrealized / collateral) * 100,
    collateral,
    exchange: p.exchange,
    leverage: p.leverage,
    swap: n(p.swap),
    stopLoss: n(p.stopLoss),
    takeProfit: n(p.takeProfit),
    trailingDistance: n(p.trailingDistance),
    openedAt: time(p.openedAt) || null,
  };
}

function toAccount(b: BackendPortfolio): Account {
  const priced = b.unpricedSymbols.length === 0;
  return {
    id: b.accountId,
    name: b.name,
    status: b.status,
    limits: b.limits,
    currency: moneyUnit(b.currency),
    accountType: b.accountType,
    forexLeverage: b.forexLeverage,
    cryptoLeverage: b.cryptoLeverage,
    usedMargin: n(b.usedMargin),
    marginEquity: n(b.marginEquity),
    marginLevel: n(b.marginLevel),
    marginCallAt: b.marginCallAt,
    challenge: b.challenge,
    totalSwap: n(b.totalSwap),
    startingBalance: Number(b.initialBalance),
    cashBalance: Number(b.cashBalance),
    available: Number(b.availableBalance),
    reserved: Number(b.reservedBalance),
    equity: priced ? Number(b.totalEquity) : null,
    realizedPnl: Number(b.realizedPnl),
    unrealizedPnl: priced ? Number(b.unrealizedPnl) : null,
    todayPnl: priced && b.todayPnl != null ? Number(b.todayPnl) : null,
    totalPnl: priced ? Number(b.netPnl) : null,
    totalPnlPct: priced ? Number(b.returnPercent) : null,
    fees: Number(b.totalFees),
    positions: b.openPositions.map(toPosition),
  };
}

const OPEN_STATUSES = new Set(["PENDING", "OPEN", "PARTIALLY_FILLED"]);
const STATUS: Record<string, OrderStatus> = {
  FILLED: "filled", CANCELLED: "canceled", REJECTED: "rejected", EXPIRED: "expired",
};
const TYPE: Record<string, OrderType> = { MARKET: "market", LIMIT: "limit", STOP_MARKET: "stop", STOP_LIMIT: "stop-limit" };

function toOrder(o: BackendOrder): Order {
  const open = OPEN_STATUSES.has(o.status);
  const createdAt = time(o.createdAt);
  return {
    id: o.id,
    symbol: o.symbol,
    exchange: o.exchange,
    stopPrice: n(o.stopPrice),
    stopLoss: n(o.stopLoss),
    takeProfit: n(o.takeProfit),
    trailingDistance: n(o.trailingDistance),
    expiresAt: o.expiresAt,
    parentOrderId: o.parentOrderId,
    side: o.side === "SELL" ? "sell" : "buy",
    type: TYPE[o.type] ?? "market",
    price: n(o.price ?? o.stopPrice),
    size: Number(o.quantity),
    filledSize: Number(o.filledQuantity),
    avgFillPrice: n(o.averageFillPrice),
    commission: Number(o.commission),
    status: open ? "open" : (STATUS[o.status] ?? "canceled"),
    rawStatus: o.status,
    triggeredAt: o.triggeredAt,
    reduceOnly: o.reduceOnly,
    rejectReason: o.rejectReason,
    source: o.source,
    cancellable: open,
    createdAt,
    updatedAt: time(o.filledAt) || time(o.updatedAt) || createdAt,
    filledAt: time(o.filledAt) || null,
  };
}

/** Orders that (partly) filled, as fills at their average price. */
export function fillsFromOrders(orders: Order[]): Fill[] {
  return orders.flatMap((o) =>
    o.filledSize > 0 && o.avgFillPrice !== null && o.avgFillPrice > 0
      ? [{ id: o.id, orderId: o.id, symbol: o.symbol, exchange: o.exchange, side: o.side, price: o.avgFillPrice, size: o.filledSize, time: o.updatedAt }]
      : [],
  );
}

// ---- Requests

export async function fetchAccount(userId: string, signal?: AbortSignal): Promise<Account> {
  const accountId = await paperAccountId(userId);
  return toAccount(await apiFetch<BackendPortfolio>(`/api/v1/paper/accounts/${accountId}/portfolio`, { signal }));
}

/** How many orders are loaded; older ones are not shown. */
export const ORDER_PAGE = 100;

/** Newest first. */
export async function fetchOrders(userId: string, limit = ORDER_PAGE, signal?: AbortSignal): Promise<Order[]> {
  const accountId = await paperAccountId(userId);
  const { orders } = await apiFetch<{ orders: BackendOrder[] }>(
    `/api/v1/paper/orders?accountId=${accountId}&limit=${limit}`,
    { signal },
  );
  return orders.map(toOrder);
}

const BACKEND_TYPE: Record<OrderType, string> = {
  market: "MARKET", limit: "LIMIT", stop: "STOP_MARKET", "stop-limit": "STOP_LIMIT",
};

export function orderRequestBody(accountId: string, symbol: string, input: PlaceOrderInput, clientOrderId: string) {
  const { type, price, stopPrice, timeInForce, expiresAt, stopLoss, takeProfit, trailingDistance } = input;
  return {
    accountId,
    symbol,
    exchange: input.exchange ?? "BINANCE",
    side: input.side === "sell" ? "SELL" : "BUY",
    type: BACKEND_TYPE[type],
    quantity: input.quantity,
    ...(type === "limit" || type === "stop-limit" ? { price } : {}),
    ...(type === "stop" || type === "stop-limit" ? { stopPrice } : {}),
    ...(type !== "market" && timeInForce ? { timeInForce } : {}),
    ...(type !== "market" && timeInForce === "GTD" ? { expiresAt } : {}),
    ...(stopLoss ? { stopLoss } : {}),
    ...(takeProfit ? { takeProfit } : {}),
    ...(trailingDistance ? { trailingDistance } : {}),
    reduceOnly: input.reduceOnly ?? false,
    clientOrderId,
  };
}

export async function placeOrder(userId: string, symbol: string, input: PlaceOrderInput, id?: string): Promise<Order> {
  const accountId = id ?? await paperAccountId(userId);
  const order = await apiFetch<BackendOrder>("/api/v1/paper/orders", {
    method: "POST",
    body: orderRequestBody(accountId, symbol, input, crypto.randomUUID()),
  });
  return toOrder(order);
}

export async function cancelOrder(orderId: string): Promise<void> {
  await apiFetch(`/api/v1/paper/orders/${encodeURIComponent(orderId)}/cancel`, { method: "POST" });
}

export async function closePosition(positionId: string): Promise<void> {
  await closePaperPosition(positionId);
}

// ---- Pre-checks

export function requiredCash(type: OrderType, price: number, quantity: number): number {
  return price * quantity * (type === "market" || type === "stop" ? 1 + MARKET_BUFFER : 1) * (1 + COMMISSION_RATE);
}

/** Quantity of `symbol` that a sell can reduce. */
export function sellableQuantity(account: Account | null, symbol: string): number {
  return account?.positions.find((p) => p.symbol === symbol && p.side === "long")?.size ?? 0;
}

export type OrderField = "amount" | "price" | "stopPrice" | "general";

/** Applies to ticket orders. The dedicated position close action stays available at the cap. */
export function accountOrderIssue(account: Pick<Account, "name" | "status" | "limits">, hasPosition: boolean, reduceOnly = false) {
  const { name = "This account", status, limits } = account;
  if (status && status !== "ACTIVE") return `${name} is ${status.toLowerCase()} and can't take new orders. Pick another account to trade.`;
  if (limits && limits.openOrders >= limits.maxOpenOrders) return `${name} already has the most open orders allowed (${limits.maxOpenOrders}).`;
  if (limits && !hasPosition && !reduceOnly && limits.openPositions >= limits.maxOpenPositions) {
    return `${name} already has the most open positions allowed (${limits.maxOpenPositions}).`;
  }
  return null;
}

/** Why an order can't go out yet, and which field it is about; null when it can. */
export function orderIssue(input: {
  side: Side;
  type: OrderType;
  quantity: string;
  price: string;
  stopPrice: string;
  last: number;
  quoteTime: number;
  account: Account | null;
  symbol: string;
  now?: number;
  reduceOnly?: boolean;
}): { field: OrderField; message: string } | null {
  const issue = (field: OrderField, message: string) => ({ field, message });
  if (!input.account) return issue("general", "Waiting for your paper account balance.");
  const blocked = accountOrderIssue(input.account, input.account.positions.some((p) => p.symbol === input.symbol), input.reduceOnly);
  if (blocked) return issue("general", blocked);
  if (!(input.last > 0)) return issue("general", "Waiting for a live price.");
  const age = ((input.now ?? Date.now()) - input.quoteTime) / 1000;
  if (input.quoteTime > 0 && (age > 120 || age < -60)) return issue("general", "The quote is delayed. Wait for prices to refresh.");
  let price = input.last;
  if (input.type === "limit" || input.type === "stop-limit") {
    price = Number(input.price);
    if (!Number.isFinite(price) || price <= 0) return issue("price", "Enter a positive limit price.");
  }
  if (input.type === "stop" || input.type === "stop-limit") {
    const stop = Number(input.stopPrice);
    if (!Number.isFinite(stop) || stop <= 0) return issue("stopPrice", "Enter a positive stop price.");
    if (input.side === "buy" && stop <= input.last) return issue("stopPrice", "A buy stop must be above the current price.");
    if (input.side === "sell" && stop >= input.last) return issue("stopPrice", "A sell stop must be below the current price.");
    if (input.type === "stop") price = stop;
  }
  const q = input.quantity.trim();
  const quantity = Number(q);
  if (!/^\d*\.?\d{0,12}$/.test(q) || !Number.isFinite(quantity) || quantity <= 0) return issue("amount", "Enter a positive quantity.");
  const opposite = input.account.positions.find((p) => p.symbol === input.symbol
    && p.side === (input.side === "buy" ? "short" : "long"));
  const closing = opposite?.size ?? 0;
  if (input.reduceOnly) {
    return quantity > closing + 1e-12 ? issue("amount", "Size exceeds the position you can reduce.") : null;
  }
  if (requiredCash(input.type, price, Math.max(0, quantity - closing)) > input.account.available + 1e-8) {
    return issue("amount", "There is not enough free margin for this order.");
  }
  return null;
}
