// Terminal state: the selected pair and timeframe, its live ticker (WebSocket, REST seed and
// fallback), the market list, and the user's paper account, orders and fills from elysia-backend.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ApiError, humanizeApiError } from "./api/client";
import { onAccountRefreshRequested } from "./account-refresh";
import {
  DEFAULT_SYMBOL,
  marketKey,
  emptyTicker,
  exchangeOf,
  fetchInstrument,
  fetchMarkets,
  fetchTicker,
  type BackendInstrument,
  type ListedMarket,
} from "./api/market";
import {
  cancelOrder as cancelOrderRemote,
  closePosition as closePositionRemote,
  fetchAccount,
  fetchOrders,
  fillsFromOrders,
  placeOrder as placeOrderRemote,
  listPaperAccounts,
  savedPaperAccount,
  selectPaperAccount,
  type PaperAccount,
} from "./api/paper";
import { subscribeQuotes } from "./api/socket";
import { useAuth } from "./auth";
import { stepDecimals } from "./pricePrecision";
import { pushRecentSymbol } from "./symbol-prefs";
import type { Account, Fill, Interval, Order, PlaceOrderInput, Position, Side, Ticker } from "./types";

export type ActionResult = { ok: true; order?: Order } | { ok: false; error: string; code?: string; fields?: Record<string, string>; nextOpen?: string };

/** Loading state of something fetched in the background. */
export type LoadStatus = "loading" | "ready" | "error";

interface TradingState {
  symbol: string;
  setSymbol: (symbol: string) => void;
  markets: ListedMarket[];
  marketsStatus: LoadStatus;
  /** Fetches the market list again (after a failure). */
  reloadMarkets: () => void;
  interval: Interval;
  setInterval: (interval: Interval) => void;
  instrument: BackendInstrument | null;
  /** Decimals prices of this pair are shown with (from its tick size). */
  pricePrecision: number;
  /** Decimals a quantity of this pair may have (from its lot step). */
  quantityPrecision: number;
  account: Account | null;
  refreshTrading: () => Promise<void>;
  /** The user's open paper accounts, primary first. */
  accounts: PaperAccount[];
  /** Fetches the account list again (it changes when one is made, closed or renamed). */
  reloadAccounts: () => Promise<void>;
  /** The account in use, known before its figures have loaded. */
  accountId: string | null;
  switchPaperAccount: (id: string) => void;
  accountError: string | null;
  /** "loading" until the first account fetch lands; "error" if it never has. */
  accountStatus: LoadStatus;
  /** The last background refresh failed, so what's shown may be out of date. */
  accountStale: boolean;
  orders: Order[];
  fills: Fill[];
  positions: Position[];
  /** Open limit and market orders. */
  openOrders: Order[];
  /** Open stop orders. */
  stopOrders: Order[];
  orderHistory: Order[];
  orderSideFocus: Side;
  setOrderSideFocus: (side: Side) => void;
  placeOrder: (input: PlaceOrderInput) => Promise<ActionResult>;
  cancelOrder: (id: string) => Promise<ActionResult>;
  closePosition: (id: string) => Promise<ActionResult>;
}

const TradingContext = createContext<TradingState | null>(null);

/**
 * The live quote for the pair on screen, kept in its own context: it changes many times a second,
 * and only the price displays should re-render with it, not every panel that reads the store.
 */
interface QuoteState {
  ticker: Ticker;
  /** True while the live stream is delivering quotes for this pair. */
  live: boolean;
}

const QuoteContext = createContext<QuoteState | null>(null);

const ACCOUNT_POLL_MS = 3000;
const MARKETS_POLL_MS = 30_000;
/** Without a streamed quote for this long, fall back to REST. */
const STALE_QUOTE_MS = 10_000;
const INTERVALS: Interval[] = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"];

const stored = (key: string) => (typeof window === "undefined" ? null : window.localStorage.getItem(key));

function failure(err: unknown): ActionResult {
  if (!(err instanceof ApiError)) return { ok: false, error: humanizeApiError(err) };
  const nextOpen = err.details?.nextOpen;
  return {
    ok: false,
    error: err.code === "INSUFFICIENT_BALANCE" ? "There is not enough free margin for this order." : humanizeApiError(err),
    code: err.code,
    fields: err.fields,
    nextOpen: typeof nextOpen === "string" ? nextOpen : undefined,
  };
}

export function TradingStoreProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const currentUser = useRef(userId);
  currentUser.current = userId;

  const [symbol, setSymbolState] = useState(() => stored("terminal.symbol") || DEFAULT_SYMBOL);
  const [interval, setIntervalState] = useState<Interval>(() => {
    const saved = stored("terminal.interval") as Interval | null;
    return saved && INTERVALS.includes(saved) ? saved : "1h";
  });
  const [markets, setMarkets] = useState<ListedMarket[]>([]);
  const [marketsStatus, setMarketsStatus] = useState<LoadStatus>("loading");
  const [marketsAttempt, setMarketsAttempt] = useState(0);
  const [ticker, setTicker] = useState<Ticker>(() => emptyTicker(symbol));
  const [live, setLive] = useState(false);
  const [instrument, setInstrument] = useState<BackendInstrument | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [accounts, setAccounts] = useState<PaperAccount[]>([]);
  /** Picked in this session; kept apart from `account`, which is empty while the new one loads. */
  const [pickedAccount, setPickedAccount] = useState<string | null>(null);
  const [accountError, setAccountError] = useState<string | null>(null);
  /** At least one account fetch has finished (either way) for this user. */
  const [accountSettled, setAccountSettled] = useState(false);
  const [orders, setOrders] = useState<Order[]>([]);
  const [orderSideFocus, setOrderSideFocus] = useState<Side>("buy");

  const setSymbol = useCallback((next: string) => {
    setSymbolState(next);
    window.localStorage.setItem("terminal.symbol", next);
    pushRecentSymbol(next);
  }, []);
  const setInterval = useCallback((next: Interval) => {
    setIntervalState(next);
    window.localStorage.setItem("terminal.interval", next);
  }, []);

  // Market list for the picker. A failed refresh keeps the list it already has.
  useEffect(() => {
    const controller = new AbortController();
    setMarketsStatus((s) => (s === "error" ? "loading" : s));
    const load = () =>
      fetchMarkets(60, controller.signal)
        .then((list) => {
          setMarkets(list);
          setMarketsStatus("ready");
        })
        .catch((e) => {
          if (controller.signal.aborted) return;
          console.warn("markets list failed", e);
          setMarketsStatus((s) => (s === "ready" ? s : "error"));
        });
    void load();
    const id = window.setInterval(load, MARKETS_POLL_MS);
    return () => {
      controller.abort();
      window.clearInterval(id);
    };
  }, [marketsAttempt]);

  const reloadMarkets = useCallback(() => setMarketsAttempt((n) => n + 1), []);

  const exchange = exchangeOf(symbol);

  // Ticker: REST seed, then the WebSocket; REST again whenever the stream goes quiet.
  useEffect(() => {
    const controller = new AbortController();
    let lastStreamed = 0;
    setTicker(emptyTicker(symbol));
    setLive(false);

    const seed = () =>
      fetchTicker(symbol, controller.signal)
        .then((t) => {
          if (t && !controller.signal.aborted) setTicker(t);
        })
        .catch((e) => {
          if (!controller.signal.aborted) console.warn("ticker fetch failed", e);
        });
    void seed();

    const unsubscribe = subscribeQuotes([marketKey(symbol)], (quote) => {
      if (quote.symbol !== symbol) return;
      lastStreamed = Date.now();
      setLive(true);
      setTicker(quote.ticker);
    });
    const watchdog = window.setInterval(() => {
      if (Date.now() - lastStreamed < STALE_QUOTE_MS) return;
      setLive(false);
      void seed();
    }, STALE_QUOTE_MS);

    return () => {
      controller.abort();
      unsubscribe();
      window.clearInterval(watchdog);
    };
  }, [symbol, exchange]);

  // Trading rules for the order form.
  useEffect(() => {
    const controller = new AbortController();
    setInstrument(null);
    fetchInstrument(symbol, controller.signal)
      .then((i) => {
        if (!controller.signal.aborted) setInstrument(i);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [symbol, exchange]);

  // Paper account and orders. There is no push channel for these, so poll while the tab is visible.
  const refreshSeq = useRef(0);
  const refreshTrading = useCallback(async () => {
    if (!userId || currentUser.current !== userId) return;
    const seq = ++refreshSeq.current;
    try {
      const [nextAccount, nextOrders] = await Promise.all([fetchAccount(userId), fetchOrders(userId)]);
      if (seq !== refreshSeq.current) return; // A newer refresh started meanwhile.
      setAccount(nextAccount);
      setOrders(nextOrders);
      setAccountError(null);
    } catch (err) {
      if (seq === refreshSeq.current) setAccountError(humanizeApiError(err));
    } finally {
      if (seq === refreshSeq.current) setAccountSettled(true);
    }
  }, [userId]);

  const accountsSeq = useRef(0);
  const reloadAccounts = useCallback(async () => {
    if (!userId || currentUser.current !== userId) return;
    const seq = ++accountsSeq.current;
    try {
      const next = await listPaperAccounts();
      if (seq === accountsSeq.current) setAccounts(next);
    } catch (err) {
      if (seq === accountsSeq.current) console.warn("paper accounts failed", err); // The list it has stays.
    }
  }, [userId]);

  // Read once the account has loaded, since the first visit is what opens one.
  const loadedAccount = account?.id ?? null;
  useEffect(() => {
    if (loadedAccount) void reloadAccounts();
  }, [loadedAccount, reloadAccounts]);

  useEffect(() => {
    refreshSeq.current++;
    accountsSeq.current++;
    setAccount(null);
    setAccounts([]);
    setAccountError(null);
    setPickedAccount(null);
    setOrders([]);
    setAccountSettled(false);
    if (!userId) return;
    void refreshTrading();
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void refreshTrading();
    }, ACCOUNT_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void refreshTrading();
    };
    document.addEventListener("visibilitychange", onVisible);
    // TradingGurukul AI placed, cancelled or closed something on the server: show it without waiting for the poll.
    const offRefresh = onAccountRefreshRequested(() => void refreshTrading());
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
      offRefresh();
      refreshSeq.current++;
    };
  }, [refreshTrading, userId]);

  const switchPaperAccount = useCallback((id: string) => {
    if (!userId || currentUser.current !== userId) return;
    selectPaperAccount(userId, id);
    setPickedAccount(id);
    setAccount(null);
    setOrders([]);
    setAccountError(null);
    setAccountSettled(false);
    void refreshTrading();
  }, [userId, refreshTrading]);

  const placeOrder = useCallback(
    async (input: PlaceOrderInput): Promise<ActionResult> => {
      if (!userId) return { ok: false, error: "Please log in." };
      // Only ever the account whose figures are on screen: nothing goes out while another one loads.
      if (!account) return { ok: false, error: "Your paper account is still loading." };
      try {
        const order = await placeOrderRemote(userId, symbol, input, account.id);
        void refreshTrading();
        if (order.status === "rejected" || order.status === "expired") {
          return { ok: false, error: order.rejectReason || "The order was rejected." };
        }
        return { ok: true, order };
      } catch (err) {
        // The selected account may have changed on another device.
        void refreshTrading();
        void reloadAccounts();
        return failure(err);
      }
    },
    [account?.id, refreshTrading, reloadAccounts, symbol, userId],
  );

  const cancelOrder = useCallback(
    async (id: string): Promise<ActionResult> => {
      try {
        await cancelOrderRemote(id);
        void refreshTrading();
        return { ok: true };
      } catch (err) {
        void refreshTrading();
        return failure(err);
      }
    },
    [refreshTrading],
  );

  const closePosition = useCallback(
    async (id: string): Promise<ActionResult> => {
      try {
        await closePositionRemote(id);
        void refreshTrading();
        return { ok: true };
      } catch (err) {
        void refreshTrading();
        return failure(err);
      }
    },
    [refreshTrading],
  );

  const current = instrument?.symbol === symbol ? instrument : null;
  const pricePrecision = current?.tickSize ? stepDecimals(current.tickSize, 2) : (current?.pricePrecision ?? 2);
  const quantityPrecision = current?.stepSize ? stepDecimals(current.stepSize) : (current?.quantityPrecision ?? 8);

  const derived = useMemo(() => {
    const open = orders.filter((o) => o.status === "open");
    return {
      openOrders: open.filter((o) => o.type !== "stop" && o.type !== "stop-limit"),
      stopOrders: open.filter((o) => o.type === "stop" || o.type === "stop-limit"),
      orderHistory: orders.filter((o) => o.status !== "open"),
      fills: fillsFromOrders(orders),
    };
  }, [orders]);

  const accountStatus: LoadStatus = account ? "ready" : accountSettled && accountError ? "error" : "loading";
  const accountId = account?.id ?? pickedAccount ?? (userId ? savedPaperAccount(userId) : null);
  const accountStale = account !== null && accountError !== null;

  const value = useMemo<TradingState>(
    () => ({
      symbol,
      setSymbol,
      markets,
      marketsStatus,
      reloadMarkets,
      interval,
      setInterval,
      instrument: current,
      pricePrecision,
      quantityPrecision,
      account,
      refreshTrading,
      accounts,
      reloadAccounts,
      accountId,
      switchPaperAccount,
      accountError,
      accountStatus,
      accountStale,
      orders,
      positions: account?.positions ?? [],
      ...derived,
      orderSideFocus,
      setOrderSideFocus,
      placeOrder,
      cancelOrder,
      closePosition,
    }),
    [
      symbol, setSymbol, markets, marketsStatus, reloadMarkets, interval, setInterval, current,
      pricePrecision, quantityPrecision, account, accountError, accountStatus, accountStale, orders, refreshTrading, accounts, reloadAccounts, accountId, switchPaperAccount,
      derived, orderSideFocus, placeOrder, cancelOrder, closePosition,
    ],
  );

  const quote = useMemo<QuoteState>(() => ({ ticker, live }), [ticker, live]);
  latestQuote = { symbol: ticker.symbol, last: ticker.last };

  return (
    <TradingContext.Provider value={value}>
      <QuoteContext.Provider value={quote}>{children}</QuoteContext.Provider>
    </TradingContext.Provider>
  );
}

/** The live quote for the pair on screen. Re-renders on every tick; read it only where it's shown. */
/** The live price of the pair on the chart, kept outside React for code that must not re-render on every tick. */
let latestQuote: { symbol: string; last: number } = { symbol: "", last: 0 };
export const latestPrice = (symbol: string): number | undefined => (latestQuote.symbol === symbol && latestQuote.last > 0 ? latestQuote.last : undefined);

export function useQuote(): QuoteState {
  const ctx = useContext(QuoteContext);
  if (!ctx) throw new Error("useQuote must be used within TradingStoreProvider");
  return ctx;
}

export function useTradingStore() {
  const ctx = useContext(TradingContext);
  if (!ctx) throw new Error("useTradingStore must be used within TradingStoreProvider");
  return ctx;
}
