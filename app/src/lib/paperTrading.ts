// Paper trading against the backend (`/api/v1/paper`): virtual funds, live Binance prices.
// The backend is the authority on balances and fills; the checks here only explain problems early.
import { api } from './api';
import { DEMO_MODE } from './demoMode';
import { pairName } from './marketData';

export type PaperQuote = { ltp: number; asOf?: number; stale?: boolean; marketOpen?: boolean };
export type PaperPosition = {
  id: string; symbol: string; exchange: string; name: string; side?: 'LONG' | 'SHORT'; quantity: number; avgPrice: number;
  availableQuantity: number; reservedQuantity: number; ltp: number | null; marketValue: number | null;
  unrealizedPnl: number | null; unrealizedPnlPercent: number | null; valuationStatus: string;
};
/** One of the user's paper accounts, as the account dropdown lists it. */
export type PaperAccount = { id: string; name: string; status: string; available: number };
/** What an account has open against what it may open. */
export type AccountLimits = { openOrders: number; maxOpenOrders: number; openPositions: number; maxOpenPositions: number };
export type PaperPortfolio = {
  accountName?: string;
  /** Only an ACTIVE account takes new orders. */
  accountStatus?: string;
  limits?: AccountLimits;
  /** Cash not tied up in positions (includes funds held for open orders). */
  cashBalance: number; availableCash: number; reservedCash: number; startingBalance: number; invested: number;
  equity: number | null; marketValue: number | null; unrealizedPnl: number | null;
  realizedPnl: number; totalPnl: number | null; totalPnlPercent: number | null; totalFees?: number;
  valuationStatus: string; positions: PaperPosition[];
};
export type PaperOrder = {
  id: string; symbol: string; exchange: string; name: string; side: string; orderType: string; source?: string;
  quantity: number; limitPrice: number | null; avgFillPrice: number | null; status: string; rejectReason?: string | null;
  /** Open orders that can still be cancelled. */
  cancellable: boolean;
};
export type PaperActivity = {
  id: string; type: string; symbol: string | null; quantity: number | null; price: number | null; amount: number;
  realizedPnl: number | null; createdAt: string;
};
/** A filled paper order, positioned on the chart by fill time (unix seconds) and price. */
export type ChartTrade = { time: number; price: number; side: 'BUY' | 'SELL' };
type Balance = { accountName?: string; accountStatus?: string; limits?: AccountLimits; availableCash: number; positions: { symbol: string; exchange: string; availableQuantity: number }[] };
export type OrderDraft = { symbol: string; exchange: string; side: 'BUY' | 'SELL'; orderType: 'MARKET' | 'LIMIT'; quantity: string; limitPrice: string };

/** Mirrors the backend's reservation: 0.1% commission, plus a 2% price buffer on market buys. */
export const COMMISSION_RATE = 0.001;
export const MARKET_BUFFER = 0.02;

export function sellableQuantity(portfolio: Balance | undefined, symbol: string, exchange: string) {
  return portfolio?.positions.find(p => p.symbol === symbol && p.exchange === exchange)?.availableQuantity ?? 0;
}
export function requiredCash(orderType: 'MARKET' | 'LIMIT', price: number, quantity: number) {
  return price * quantity * (orderType === 'MARKET' ? 1 + MARKET_BUFFER : 1) * (1 + COMMISSION_RATE);
}
export function orderProblem(input: OrderDraft & { portfolio?: Balance; quote?: PaperQuote; isDemo?: boolean; now?: number }) {
  if (input.isDemo) return 'Demo preview is read-only. Sign in to the connected app to place paper trades.';
  if (!input.portfolio || !Number.isFinite(input.portfolio.availableCash)) return 'Waiting for your backend account balance.';
  const { accountStatus: status, accountName: account = 'This account', limits } = input.portfolio;
  if (status && status !== 'ACTIVE') return `${account} is ${status.toLowerCase()} and cannot take new orders. Pick another account to trade.`;
  if (limits && limits.openOrders >= limits.maxOpenOrders) return `${account} already has the most open orders allowed (${limits.maxOpenOrders}).`;
  if (limits && input.side === 'BUY' && limits.openPositions >= limits.maxOpenPositions && !input.portfolio.positions.some(p => p.symbol === input.symbol)) {
    return `${account} already has the most open positions allowed (${limits.maxOpenPositions}).`;
  }
  const q = input.quote;
  if (!q || !Number.isFinite(q.ltp) || q.ltp <= 0) return 'A current quote is required to place an order.';
  const age = ((input.now ?? Date.now()) / 1000) - (q.asOf ?? 0);
  if (q.stale || age > 120 || age < -60) return 'The quote is delayed. Refresh prices before trading.';
  if (q.marketOpen === false) return 'This market is closed. Try again when it opens.';
  const quantity = Number(input.quantity.trim());
  if (!/^\d*\.?\d{0,8}$/.test(input.quantity.trim()) || !Number.isFinite(quantity) || quantity <= 0) return 'Enter a positive quantity with up to 8 decimals.';
  const price = input.orderType === 'LIMIT' ? Number(input.limitPrice) : q.ltp;
  if (!Number.isFinite(price) || price <= 0) return 'Enter a positive limit price.';
  if (input.side === 'BUY') {
    const needed = requiredCash(input.orderType, price, quantity);
    if (!Number.isFinite(needed) || needed > input.portfolio.availableCash + 1e-8) return 'This order exceeds your available virtual cash (including the 0.1% fee).';
  }
  if (input.side === 'SELL' && quantity > sellableQuantity(input.portfolio, input.symbol, input.exchange)) return 'You do not own enough available quantity of this pair to sell.';
  return null;
}

// ---- Backend shapes

type BackendAccount = { id: string; name: string; status: string; currency: string; availableBalance: string; createdAt: string };
type BackendPosition = {
  id: string; exchange: string; symbol: string; side: 'LONG' | 'SHORT'; status: string; quantity: string; averageEntryPrice: string;
  collateral: string; markPrice: string | null; unrealizedPnl: string | null; exposure: string;
};
type BackendPortfolio = {
  accountId: string; name?: string; status?: string; limits?: AccountLimits; initialBalance: string; cashBalance: string; availableBalance: string; reservedBalance: string; totalEquity: string;
  realizedPnl: string; unrealizedPnl: string; totalFees: string; netPnl: string; returnPercent: string;
  openPositions: BackendPosition[]; unpricedSymbols: string[];
};
type BackendOrder = {
  id: string; exchange: string; symbol: string; side: 'BUY' | 'SELL'; type: string; quantity: string; price: string | null;
  stopPrice: string | null; status: string; filledQuantity: string; averageFillPrice: string | null; commission: string;
  source: string; rejectReason: string | null; createdAt: string; filledAt: string | null;
};

const n = (value: string | null | undefined) => (value == null ? null : Number(value));

/** Starting virtual balance of the account the app creates on first use (USDT, treated as USD). */
export const STARTING_BALANCE = '100000';
/** The user's open accounts, oldest first: the first one made is Account 1. Closed accounts are left out. */
export function openAccounts(accounts: BackendAccount[]): PaperAccount[] {
  return accounts.filter(a => a.status !== 'CLOSED')
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    .map(a => ({ id: a.id, name: a.name, status: a.status, available: Number(a.availableBalance) }));
}

/** The account to start on: the first active one (Account 1), or a paused one when none is active. */
export function startingAccount(accounts: PaperAccount[]): string | null {
  return (accounts.find(a => a.status === 'ACTIVE') ?? accounts[0])?.id ?? null;
}

let accountsRequest: { userId: string; promise: Promise<PaperAccount[]> } | null = null;

/** The user's paper accounts, opening the first one when there is none. One request per user at a time. */
export function fetchAccounts(userId: string): Promise<PaperAccount[]> {
  if (DEMO_MODE) return Promise.resolve([{ id: 'demo', name: 'Demo account', status: 'ACTIVE', available: 0 }]);
  if (accountsRequest?.userId === userId) return accountsRequest.promise;
  const promise = (async () => {
    const { accounts } = await api<{ accounts: BackendAccount[] }>('/api/v1/paper/accounts?limit=200');
    const open = openAccounts(accounts);
    if (open.length) return open;
    return openAccounts([await api<BackendAccount>('/api/v1/paper/accounts', { method: 'POST', body: { name: 'Main', initialBalance: STARTING_BALANCE } })]);
  })();
  accountsRequest = { userId, promise };
  const done = () => { if (accountsRequest?.promise === promise) accountsRequest = null; };
  promise.then(done, done);
  return promise;
}

function toPosition(p: BackendPosition): PaperPosition {
  const unrealized = n(p.unrealizedPnl);
  const collateral = Number(p.collateral);
  return {
    id: p.id, symbol: p.symbol, exchange: p.exchange, name: pairName(p.symbol), side: p.side,
    quantity: Number(p.quantity), avgPrice: Number(p.averageEntryPrice), availableQuantity: p.side === 'LONG' ? Number(p.quantity) : 0,
    reservedQuantity: 0, ltp: n(p.markPrice),
    // What the position is worth to the account: its collateral plus open profit or loss.
    marketValue: unrealized === null ? null : collateral + unrealized,
    unrealizedPnl: unrealized, unrealizedPnlPercent: unrealized === null || collateral <= 0 ? null : (unrealized / collateral) * 100,
    valuationStatus: unrealized === null ? 'delayed' : 'current',
  };
}

export function toPortfolio(b: BackendPortfolio): PaperPortfolio {
  const positions = b.openPositions.map(toPosition);
  const invested = b.openPositions.reduce((sum, p) => sum + Number(p.collateral), 0);
  const priced = b.unpricedSymbols.length === 0;
  return {
    accountName: b.name, accountStatus: b.status, limits: b.limits,
    cashBalance: Number(b.cashBalance) - invested,
    availableCash: Number(b.availableBalance),
    reservedCash: Number(b.reservedBalance) - invested,
    startingBalance: Number(b.initialBalance),
    invested,
    equity: priced ? Number(b.totalEquity) : null,
    marketValue: priced ? positions.reduce((sum, p) => sum + (p.marketValue ?? 0), 0) : null,
    unrealizedPnl: priced ? Number(b.unrealizedPnl) : null,
    realizedPnl: Number(b.realizedPnl),
    totalPnl: priced ? Number(b.netPnl) : null,
    totalPnlPercent: priced ? Number(b.returnPercent) : null,
    totalFees: Number(b.totalFees),
    valuationStatus: priced ? 'current' : 'delayed',
    positions,
  };
}

const OPEN_STATUSES = new Set(['PENDING', 'OPEN', 'PARTIALLY_FILLED']);
function toOrder(o: BackendOrder): PaperOrder {
  return {
    id: o.id, symbol: o.symbol, exchange: o.exchange, name: pairName(o.symbol), side: o.side,
    orderType: o.type === 'STOP_MARKET' ? 'STOP' : o.type, source: o.source, quantity: Number(o.quantity),
    limitPrice: n(o.price ?? o.stopPrice), avgFillPrice: n(o.averageFillPrice),
    status: OPEN_STATUSES.has(o.status) ? 'PENDING' : o.status, rejectReason: o.rejectReason, cancellable: OPEN_STATUSES.has(o.status),
  };
}

// ---- Requests

export async function fetchPortfolio(accountId: string, signal?: AbortSignal): Promise<PaperPortfolio> {
  if (DEMO_MODE) return api<PaperPortfolio>('/api/trading/portfolio', { signal });
  return toPortfolio(await api<BackendPortfolio>(`/api/v1/paper/accounts/${accountId}/portfolio`, { signal }));
}

export async function fetchOrders(accountId: string, signal?: AbortSignal): Promise<{ orders: PaperOrder[] }> {
  if (DEMO_MODE) {
    const { orders } = await api<{ orders: Omit<PaperOrder, 'cancellable'>[] }>('/api/trading/orders', { signal });
    return { orders: orders.map(o => ({ ...o, cancellable: o.status === 'PENDING' })) };
  }
  const { orders } = await api<{ orders: BackendOrder[] }>(`/api/v1/paper/orders?accountId=${accountId}&limit=30`, { signal });
  return { orders: orders.map(toOrder) };
}

type FillRow = {
  symbol: string; exchange: string; side: string; averageFillPrice: string | number | null;
  filledAt?: string | null; createdAt?: string | null;
};

/** Filled orders for one pair, kept only when the fill has a time and a price. */
export function toChartTrades(orders: FillRow[], symbol: string, exchange: string): ChartTrade[] {
  const wanted = symbol.toUpperCase();
  const venue = exchange.toUpperCase();
  const trades: ChartTrade[] = [];
  for (const order of orders) {
    if (order.symbol.toUpperCase() !== wanted || order.exchange.toUpperCase() !== venue) continue;
    const side = order.side === 'BUY' || order.side === 'SELL' ? order.side : null;
    if (!side) continue;
    const price = typeof order.averageFillPrice === 'number' ? order.averageFillPrice : n(order.averageFillPrice);
    const time = Math.floor(new Date(order.filledAt ?? order.createdAt ?? '').getTime() / 1000);
    if (price === null || !Number.isFinite(price) || price <= 0 || !Number.isFinite(time)) continue;
    trades.push({ time, price, side });
  }
  return trades;
}

/** Filled paper buys and sells for the chart of one pair. */
export async function fetchChartTrades(accountId: string, symbol: string, exchange: string, signal?: AbortSignal): Promise<ChartTrade[]> {
  const wanted = symbol.toUpperCase();
  const venue = exchange.toUpperCase();
  if (DEMO_MODE) {
    const { transactions } = await api<{ transactions: { type: string; symbol: string | null; exchange?: string; price: number | null; createdAt: string }[] }>('/api/trading/transactions', { signal });
    return toChartTrades(transactions.flatMap(tx => {
      if (!tx.symbol || (tx.type !== 'BUY' && tx.type !== 'SELL')) return [];
      return [{ symbol: tx.symbol, exchange: tx.exchange ?? venue, side: tx.type, averageFillPrice: tx.price, createdAt: tx.createdAt }];
    }), wanted, venue);
  }
  const { orders } = await api<{ orders: BackendOrder[] }>(
    `/api/v1/paper/orders?accountId=${accountId}&symbol=${encodeURIComponent(wanted)}&status=FILLED&limit=200`,
    { signal },
  );
  return toChartTrades(orders, wanted, venue);
}

/** Recent fills, newest first, as account activity. */
export async function fetchActivity(accountId: string, signal?: AbortSignal): Promise<{ transactions: PaperActivity[] }> {
  if (DEMO_MODE) return api('/api/trading/transactions', { signal });
  const { orders } = await api<{ orders: BackendOrder[] }>(`/api/v1/paper/orders?accountId=${accountId}&status=FILLED&limit=20`, { signal });
  return {
    transactions: orders.map(o => {
      const quantity = Number(o.filledQuantity), price = n(o.averageFillPrice);
      return { id: o.id, type: o.side, symbol: o.symbol, quantity, price, amount: price === null ? 0 : quantity * price,
        realizedPnl: null, createdAt: o.filledAt ?? o.createdAt };
    }),
  };
}

export type PlacedOrder = { order: PaperOrder; fillPrice: number | null };

/** Places the order on `accountId` and no other: the backend checks it is the user's and refuses otherwise. */
export async function placeOrder(accountId: string, input: {
  symbol: string; side: 'BUY' | 'SELL'; orderType: 'MARKET' | 'LIMIT'; quantity: string; limitPrice?: string; clientOrderId: string;
}): Promise<PlacedOrder> {
  if (DEMO_MODE) throw new Error('Demo preview is read-only.');
  const order = await api<BackendOrder>('/api/v1/paper/orders', {
    method: 'POST',
    body: {
      accountId, symbol: input.symbol, side: input.side, type: input.orderType, quantity: input.quantity,
      ...(input.orderType === 'LIMIT' ? { price: input.limitPrice } : {}),
      // The app only sells what it holds; the backend also supports shorts, which the app does not offer.
      reduceOnly: input.side === 'SELL',
      clientOrderId: input.clientOrderId,
    },
  });
  return { order: toOrder(order), fillPrice: n(order.averageFillPrice) };
}

export async function cancelOrder(orderId: string) {
  if (DEMO_MODE) return api(`/api/trading/orders/${encodeURIComponent(orderId)}`, { method: 'DELETE' });
  return api(`/api/v1/paper/orders/${encodeURIComponent(orderId)}/cancel`, { method: 'POST' });
}

export async function closePosition(positionId: string) {
  return api(`/api/v1/paper/positions/${encodeURIComponent(positionId)}/close`, { method: 'POST' });
}

