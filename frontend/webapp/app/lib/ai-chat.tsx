// The AI chats behind every surface: the AI home page, the floating bubble and the panels docked on
// the Chart and Backtest pages. Each page has its own chat (and its own history), so the Chart's
// assistant talks about the chart on screen and the Backtest's about backtests. The store lives
// above the pages (in the app layout), so a reply keeps streaming in its chat when the user moves
// to another page; when the assistant itself moves them mid-reply, the chat comes along so they can
// watch it finish. It carries out the assistant's app actions as they stream in: open a page,
// switch the pair, add indicators, draw on the chart. Chart changes are applied straight away with
// an "Undo" toast and drawn in the chat; the Chart page itself opens only when the user asked the
// assistant to open it (or clicks Open chart). Every sign-in starts on new chats; earlier ones are
// in each page's History.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import {
  aiErrorMessage,
  conversationMessages,
  createConversation,
  fromStored,
  saveStrategyDraft,
  streamMessage,
  type AiBlock,
  type AppPage,
  type AttachmentRef,
  type ChartCommandData,
  type ChartCommandDrawing,
  type ChatMessage,
  type Rework,
  type TerminalCommandData,
  type TurnContext,
} from "./api/ai";
import { ApiError } from "./api/client";
import { exchangeOf, registerExchange } from "./api/market";
import { announceAiAction, markAiNavigation } from "./ai-cue";
import { publishBacktestEvent } from "./backtest-bus";
import { replayCommandOf, requestRunReplay, runReplayContext } from "./run-replay";
import { aiFocus, focusContext } from "./ai-focus";
import type { StrategyDefinition } from "./api/backtest";
import { openAiPanelOnChart } from "./layout";
import { useAuth } from "./auth";
import { latestPrice, useTradingStore } from "./trading-store";
import { currentTerminal, requestTimeframe, terminalInReplay } from "./terminal-bridge/bridge";
import { toTerminalTf } from "./terminal-bridge/convert";
import { chartPicture } from "./terminal-bridge/picture";
import { applyTerminalCommand, terminalSnapshot } from "./terminal-control";
import { chartReadings } from "./terminal-bridge/readings";
import type { Account, Interval, Order } from "./types";
import { useToast } from "../components/ui/Toast";
import { aiDrawingId, applyChartChange, chartSnapshot, removesRange } from "../components/chart/chart-control";
import { chartKey, rangeFor, setTrackedRange, stopTracking, trackingState } from "./tracking";
import { bindVoiceSend, replyFinished, spokenTurnStarted, wantsSpokenReply } from "./voice";
import { levelDrawings } from "../components/chart/drawing-store";
import { CHART_THEME } from "../components/chart/chart-theme";
import type { Drawing, DrawingKind } from "../components/chart/drawings";
import type { BlockActions } from "../components/ai/AiBlocks";

/** Each page's open chat, per tab and per sign-in: { session, pages: { chart: id, … } } in sessionStorage. */
const CHATS_KEY = "tradinggurukul.ai.chats";
/** Where the single shared chat used to be kept; read once (as the AI home's chat), then removed. */
const SINGLE_CHAT_KEY = "tradinggurukul.ai.chat";
const LEGACY_CONVERSATION_KEY = "terminal.ai.conversation";

type PageChats = Partial<Record<AppPage, string>>;

/**
 * The chats to reopen: only ones opened in this tab during this same sign-in, so a reload keeps your
 * chats but signing in (again, or as someone else) always starts on new ones.
 */
function savedChats(sessionId: string | null): PageChats {
  if (typeof window === "undefined" || !sessionId) return {};
  try {
    window.localStorage.removeItem(LEGACY_CONVERSATION_KEY);
    const single = JSON.parse(window.sessionStorage.getItem(SINGLE_CHAT_KEY) ?? "null") as { session?: unknown; id?: unknown } | null;
    window.sessionStorage.removeItem(SINGLE_CHAT_KEY);
    const saved = JSON.parse(window.sessionStorage.getItem(CHATS_KEY) ?? "null") as { session?: unknown; pages?: Record<string, unknown> } | null;
    const out: PageChats = {};
    if (single?.session === sessionId && typeof single.id === "string") out.home = single.id;
    if (saved?.session === sessionId && saved.pages) {
      for (const page of CHAT_PAGES) {
        const id = saved.pages[page];
        if (typeof id === "string" && UUID.test(id)) out[page] = id;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveChats(sessionId: string | null, chats: PageChats) {
  try {
    // Only real conversations: a chat whose first message is still being sent has no id yet.
    const pages = Object.fromEntries(Object.entries(chats).filter(([, id]) => id && UUID.test(id)));
    if (sessionId && Object.keys(pages).length) window.sessionStorage.setItem(CHATS_KEY, JSON.stringify({ session: sessionId, pages }));
    else window.sessionStorage.removeItem(CHATS_KEY);
  } catch {
    // Blocked storage: the chats still work, they just aren't reopened after a reload.
  }
}
const INTERVALS: readonly string[] = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"];

export const PAGE_LABEL: Record<AppPage, string> = {
  home: "TradingGurukul AI", market: "Market", chart: "Chart", backtest: "Backtest", portfolio: "Portfolio", news: "News", calendar: "Calendar", community: "Community",
};

export const PAGE_PATH: Record<AppPage, string> = {
  home: "/home",
  market: "/market",
  chart: "/chart",
  backtest: "/backtests",
  portfolio: "/portfolio",
  news: "/news",
  calendar: "/calendar",
  // No Community page on the web yet: the assistant's "open Community" lands on the AI home.
  community: "/home",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Pages with their own chat, in sidebar order. */
export const CHAT_PAGES: AppPage[] = ["home", "market", "chart", "backtest", "portfolio", "news", "calendar"];

/** The page whose chat a path shows; anything else uses the AI home's. */
export function chatPageOf(pathname: string): AppPage {
  return CHAT_PAGES.find((page) => pathname.startsWith(PAGE_PATH[page])) ?? "home";
}

/** The Backtest page's open run, from `?run=`. */
function backtestOnScreen(search: string): string | undefined {
  const id = new URLSearchParams(search).get("run");
  return id && UUID.test(id) ? id : undefined;
}

/** What the assistant is told about where the user is. */
function contextFor(page: AppPage, symbol: string, interval: string, search = "", terminal?: { account: Account | null; workingOrders: Order[] }): TurnContext {
  const base = { symbol, exchange: exchangeOf(symbol) };
  switch (page) {
    case "backtest": {
      const backtestId = backtestOnScreen(search);
      // The replay of that run, when it is showing: "here" and "this moment" mean where it is.
      const replay = runReplayContext();
      const { backtestId: replayOf, ...moment } = replay ?? { backtestId: undefined };
      return { ...base, mode: "chat", from: "backtests", ...(backtestId ? { backtestId } : {}), ...(replay && replayOf === backtestId ? { backtestReplay: moment as TurnContext["backtestReplay"] } : {}) };
    }
    case "chart": {
      // Exactly what is on the chart, so "this chart" means the pair, timeframe and indicators shown.
      // Tracking is per chart: the assistant hears about it only for the chart it is on.
      const tracking = trackingState();
      const range = rangeFor(tracking.ranges, symbol, interval);
      const tracked = !!range || tracking.wanted === chartKey(symbol, interval);
      return {
        ...base,
        mode: "analysis",
        from: "instrument",
        timeframe: interval,
        // Plus what each indicator reads right now, straight from the terminal's own calculations.
        chart: { ...chartSnapshot(symbol), ...chartReadings(currentTerminal()) },
        // Everything else on the terminal: panels, alerts, watchlist, layouts, drawings, the paper account.
        ...(terminal ? { terminal: terminalSnapshot({ symbol, price: latestPrice(symbol), ...terminal }) } : {}),
        ...(tracked ? { tracking: range ? { low: range.low, high: range.high } : {} } : {}),
      };
    }
    case "portfolio":
      return { ...base, mode: "portfolio", from: "portfolio_holdings" };
    case "market":
      return { ...base, mode: "chat", from: "markets" };
    case "calendar":
    case "news": {
      // The event, earnings report or headline they picked, so "this event" or "this article" means it.
      const focus = aiFocus();
      return { ...base, mode: "chat", from: page, ...(focus ? focusContext(focus) : {}) };
    }
    case "community":
      return { ...base, mode: "chat", from: page };
    default:
      return { ...base, mode: "chat", from: "ai" };
  }
}

/** Points each drawing tool is stored with (a position box: entry, target, stop). */
const POINTS: Record<ChartCommandDrawing["kind"], number> = {
  hline: 1, hray: 1, vline: 1, text: 1, trend: 2, ray: 2, extended: 2, arrow: 2, fib: 2, rect: 2, callout: 2, measure: 2, channel: 3, long: 3, short: 3,
};

function drawingColor(color: ChartCommandDrawing["color"]): string {
  switch (color) {
    case "support":
      return CHART_THEME.up;
    case "resistance":
      return CHART_THEME.down;
    case "accent":
      return "#22d3ee";
    default:
      return "#bf5af2";
  }
}

/** The assistant's drawings → chart drawings; malformed ones are dropped. */
export function toChartDrawings(list: ChartCommandDrawing[] | undefined): Drawing[] {
  const out: Drawing[] = [];
  for (const d of list ?? []) {
    const want = POINTS[d.kind];
    if (!want) continue;
    const points = (d.points ?? []).filter((p) => Number.isFinite(p.time) && Number.isFinite(p.price) && p.price > 0).slice(0, want);
    if (points.length < want) continue;
    out.push({
      // Tagged as the AI's (and by kind), so "remove what you drew" can find it later.
      id: aiDrawingId(d.tag),
      kind: d.kind as DrawingKind,
      points,
      color: drawingColor(d.color),
      ...(d.kind === "text" || d.kind === "callout" ? { text: (d.text ?? "").slice(0, 60) || "Note" } : {}),
    });
  }
  return out;
}

type AiChatData = {
  /** The page whose chat is shown (the page the user is on). */
  page: AppPage;
  /** Its conversation, once the first message has created it. */
  conversationId: string | null;
  messages: ChatMessage[];
  loading: boolean;
  /** A reply is streaming into this page's chat. */
  busy: boolean;
};

/** How a sent message ended: the reply's text, or why there is none. */
export type SendResult = { ok: boolean; text: string; error?: string };

/** Stable callbacks: components that only send (Market, Portfolio) don't re-render per token. */
type AiChatActions = {
  /**
   * Sends to the current page's chat, or to `page`'s when the caller is about to go there. Resolves
   * when the reply has finished; null when nothing was sent (empty, or a reply is still streaming).
   */
  send: (text: string, options?: { page?: AppPage; attachments?: AttachmentRef[] }) => Promise<SendResult | null>;
  /**
   * Answers again from one of the user's saved questions in this page's chat: edited (`text` is the
   * new question) or redone (`rework`). That question and everything after it are replaced once
   * the new reply is saved; if the reply fails, the chat is as it was.
   */
  resend: (questionId: string, text: string, rework?: Rework) => Promise<SendResult | null>;
  stop: () => void;
  /** Starts a new chat on the current page; the previous one stays in its history. */
  newChat: () => void;
  /** Opens a chat from history on the current page, or on `page` when the caller is going there. */
  openConversation: (id: string, page?: AppPage) => void;
  /** A conversation was deleted (from the history list). */
  forget: (id: string) => void;
  actionsFor: (messageId: string) => BlockActions;
  /** Re-apply a chart change from an earlier reply (`byAi` while a reply streams). */
  applyChart: (data: ChartCommandData, byAi?: boolean) => void;
};

type AiChatState = AiChatData & AiChatActions;

type Thread = { messages: ChatMessage[]; loading: boolean; busy: boolean };
const EMPTY_THREAD: Thread = { messages: [], loading: false, busy: false };
const NO_MESSAGES: ChatMessage[] = [];

const AiChatDataContext = createContext<AiChatData | null>(null);
const AiChatActionsContext = createContext<AiChatActions | null>(null);

export function AiChatProvider({ children }: { children: ReactNode }) {
  const { symbol, setSymbol, interval, setInterval, account, openOrders, stopOrders } = useTradingStore();
  /** The paper account as the terminal shows it, for the assistant's view of the terminal. */
  const tradingRef = useRef<{ account: Account | null; workingOrders: Order[] }>({ account: null, workingOrders: [] });
  tradingRef.current = { account, workingOrders: [...openOrders, ...stopOrders] };
  const navigate = useNavigate();
  const location = useLocation();
  const { toast } = useToast();
  const { sessionId } = useAuth();
  const sessionRef = useRef(sessionId);
  sessionRef.current = sessionId;

  // Each page's open chat: a conversation id, or "new:<page>:<time>" while its first message creates
  // it. Several pages can show the same chat (the assistant took the user there mid-reply).
  const [chats, setChats] = useState<PageChats>(() => savedChats(sessionId));
  const chatsRef = useRef(chats);
  // Messages per chat, kept while the app is open so switching pages never refetches or loses a reply.
  const [threads, setThreads] = useState<Record<string, Thread>>({});
  const threadsRef = useRef(threads);
  threadsRef.current = threads;
  const aborts = useRef(new Map<string, AbortController>());
  /** Chats with a reply streaming; updated synchronously so a double click can't send twice. */
  const busyKeys = useRef(new Set<string>());

  // Always-current values for callbacks that run while a reply streams.
  const symbolRef = useRef(symbol);
  symbolRef.current = symbol;
  const intervalRef = useRef(interval);
  intervalRef.current = interval;
  const pathRef = useRef(location.pathname);
  pathRef.current = location.pathname;
  const searchRef = useRef(location.search);
  searchRef.current = location.search;

  const page = chatPageOf(location.pathname);
  const activeKey = chats[page] ?? null;

  useEffect(() => saveChats(sessionRef.current, chats), [chats]);

  /** Points `page` at a chat (or at none, for a new one). */
  const setChat = useCallback((target: AppPage, key: string | undefined) => {
    const next = { ...chatsRef.current };
    if (key) next[target] = key;
    else delete next[target];
    chatsRef.current = next;
    setChats(next);
  }, []);

  const patchThread = useCallback((key: string, fn: (t: Thread) => Thread) => {
    setThreads((all) => ({ ...all, [key]: fn(all[key] ?? EMPTY_THREAD) }));
  }, []);

  /** Updates the reply that is still streaming at the end of a chat. */
  const patchLast = useCallback(
    (key: string, fn: (m: ChatMessage) => ChatMessage) =>
      patchThread(key, (t) => {
        const last = t.messages.at(-1);
        return last && last.role === "assistant" && !last.final ? { ...t, messages: [...t.messages.slice(0, -1), fn(last)] } : t;
      }),
    [patchThread],
  );

  /** The first message created the conversation: move its chat from the temporary key to the real id. */
  const rekey = useCallback((from: string, to: string) => {
    setThreads((all) => {
      const { [from]: moved, ...rest } = all;
      return { ...rest, [to]: moved ?? EMPTY_THREAD };
    });
    const next = Object.fromEntries(Object.entries(chatsRef.current).map(([p, k]) => [p, k === from ? to : k])) as PageChats;
    chatsRef.current = next;
    setChats(next);
    const abort = aborts.current.get(from);
    if (abort) {
      aborts.current.delete(from);
      aborts.current.set(to, abort);
    }
    if (busyKeys.current.delete(from)) busyKeys.current.add(to);
  }, []);

  /** Stops a chat's reply unless another page is still showing that chat. */
  const abortIfHidden = useCallback((key: string | undefined, leaving: AppPage) => {
    if (!key) return;
    const shownElsewhere = Object.entries(chatsRef.current).some(([p, k]) => p !== leaving && k === key);
    if (!shownElsewhere) aborts.current.get(key)?.abort();
  }, []);

  // Load the open chat of the page the user is on, once; later visits reuse what is in memory.
  useEffect(() => {
    if (!activeKey || !UUID.test(activeKey) || threadsRef.current[activeKey]) return;
    const key = activeKey;
    patchThread(key, () => ({ messages: [], loading: true, busy: false }));
    conversationMessages(key)
      .then((messages) => patchThread(key, (t) => ({ ...t, messages, loading: false })))
      .catch((err) => {
        if (err instanceof ApiError && err.status === 404) {
          for (const [p, k] of Object.entries(chatsRef.current)) if (k === key) setChat(p as AppPage, undefined);
          setThreads(({ [key]: _gone, ...rest }) => rest);
        } else patchThread(key, (t) => ({ ...t, loading: false }));
      });
  }, [activeKey, patchThread, setChat]);

  useEffect(() => () => aborts.current.forEach((a) => a.abort()), []);

  /** Puts a pair (and timeframe) on the chart; registers its exchange first so data loads from the right feed. */
  const focusPair = useCallback(
    (pair?: string, exchange?: string, timeframe?: string) => {
      if (pair) {
        const upper = pair.toUpperCase();
        if (exchange) registerExchange(upper, exchange.toUpperCase());
        if (upper !== symbolRef.current) setSymbol(upper);
      }
      if (timeframe && INTERVALS.includes(timeframe)) {
        // The chart opens on it; on screen it follows the app's interval.
        if (!currentTerminal()) requestTimeframe(toTerminalTf(timeframe as Interval));
        if (timeframe !== intervalRef.current) setInterval(timeframe as Interval);
      }
    },
    [setSymbol, setInterval],
  );

  /**
   * Opens a page with a view transition; `byAi` plays the richer "the AI took you here" version.
   * When the assistant moves the user mid-reply, `chat` (the replying chat) opens on the new page
   * too, so they watch the reply finish there instead of landing on that page's own chat.
   */
  const goTo = useCallback(
    (target: AppPage, byAi = false, chat?: string) => {
      const path = PAGE_PATH[target] ?? "/home";
      if (pathRef.current.startsWith(path)) return;
      if (byAi && chat) setChat(target, chat);
      if (target === "chart") openAiPanelOnChart();
      if (byAi) markAiNavigation();
      navigate(path, { viewTransition: true });
    },
    [navigate, setChat],
  );

  /** A replay owns the chart until it ends: says so, and the change is not made. */
  const refusedByReplay = useCallback(() => {
    if (!terminalInReplay()) return false;
    toast({ id: "ai-chart", tone: "error", title: "The chart is in replay", description: "End the replay, then ask again." });
    return true;
  }, [toast]);

  const applyChart = useCallback(
    (data: ChartCommandData, byAi = false, chat?: string) => {
      if (refusedByReplay()) return;
      const before = { symbol: symbolRef.current, interval: intervalRef.current };
      const pair = data.symbol.toUpperCase();
      const onChart = pathRef.current.startsWith("/chart");
      focusPair(pair, data.exchange, data.timeframe);
      // The chart is drawn in the chat; the assistant opens the Chart page only when asked to.
      if (byAi && (onChart || data.open)) {
        announceAiAction(onChart ? "Updating your chart" : "Opening your chart", `${pair}${data.timeframe ? ` · ${data.timeframe}` : ""}`);
      }
      if (byAi && data.open) goTo("chart", true, chat);
      const { undo, applied, removed, waiting } = applyChartChange({
        symbol: pair,
        indicators: data.indicators,
        chartType: data.chartType,
        removeDrawings: data.removeDrawings,
        drawings: toChartDrawings(data.drawings),
      });
      // Active tracking follows the assistant: a new range is watched from now on (and switches
      // tracking on when the user asked for it in words); erasing the range ends it.
      if (byAi && data.tracking) {
        setTrackedRange({ symbol: pair, interval: data.timeframe ?? intervalRef.current, low: data.tracking.low, high: data.tracking.high });
      } else if (byAi && data.removeDrawings && removesRange(data.removeDrawings)) {
        // Erasing the range on a pair ends tracking for that pair; other pairs keep theirs.
        for (const r of trackingState().ranges.filter((x) => x.symbol === pair)) stopTracking(r.symbol, r.interval);
      }
      // A new tracking range replaces the old one quietly: "nothing to erase" would only be noise.
      const erased = data.removeDrawings && !waiting && !(data.tracking && !removed) ? [removed ? `${removed} drawing${removed === 1 ? "" : "s"} erased` : "Nothing to erase"] : [];
      const lines = data.summary?.length ? data.summary.filter((l) => !l.startsWith("Erased")) : applied.filter((l) => !/^erased|^nothing to erase/.test(l));
      const detail = [...erased, ...lines].slice(0, 4).join(" · ");
      toast({
        id: "ai-chart",
        tone: "success",
        title: `TradingGurukul AI updated ${pair}${data.timeframe ? ` · ${data.timeframe}` : ""}`,
        description: detail || undefined,
        duration: 12_000,
        action: {
          label: "Undo",
          onClick: () => {
            undo();
            if (before.symbol !== symbolRef.current) setSymbol(before.symbol);
            if (before.interval !== intervalRef.current) setInterval(before.interval);
            toast({ id: "ai-chart", title: "Chart restored" });
          },
        },
      });
    },
    [focusPair, goTo, refusedByReplay, setSymbol, setInterval, toast],
  );

  /** Applies what the assistant did on the trading terminal: panels, alerts, watchlist, layouts, the account. */
  const applyTerminal = useCallback(
    (data: TerminalCommandData, byAi = false, chat?: string) => {
      const applied = applyTerminalCommand(data, latestPrice);
      // A replay keeps its layout: say so, and don't list the layout among what was done.
      const lines = applied.layoutRefused
        ? ["Its layout was left as it is. End the replay, then ask again", ...data.summary.filter((l) => !/^(Layout: |Charts: |Loaded the layout|Saved the layout)/.test(l))]
        : data.summary;
      const failed = (description: string) => toast({ id: "ai-terminal", tone: "error", title: "The layout was not changed", description });
      applied.layout?.then(
        (r) => r.missingLayout && failed(`No saved layout is called “${r.missingLayout}”`),
        () => failed("The saved layouts could not be reached. Try again."),
      );
      if (byAi) announceAiAction("Updating your terminal", lines[0]);
      // The terminal is the Chart page: go there when the change is something to look at.
      if (byAi && data.open && !pathRef.current.startsWith("/chart")) goTo("chart", true, chat);
      toast({ id: "ai-terminal", tone: applied.layoutRefused ? "error" : "success", title: applied.layoutRefused ? "The chart is in replay" : "TradingGurukul AI updated your terminal", description: lines.slice(0, 4).join(" · ") || undefined, duration: 9000 });
    },
    [goTo, toast],
  );

  /** Opens a run's full analysis in the Backtest space (or just selects it when already there). */
  const openBacktest = useCallback(
    (id: string, byAi = false, chat?: string) => {
      publishBacktestEvent({ type: "run", id });
      const here = pathRef.current.startsWith("/backtest");
      if (here && backtestOnScreen(searchRef.current) === id) return;
      if (byAi && !here) {
        markAiNavigation();
        if (chat) setChat("backtest", chat);
      }
      navigate(`/backtest?run=${encodeURIComponent(id)}`, { viewTransition: !here, replace: here });
    },
    [navigate, setChat],
  );

  /** App actions inside a streaming reply (in chat `chat`). Stored replies never re-run them. */
  const runBlock = useCallback(
    (block: AiBlock, chat: string) => {
      // The Backtest space follows the assistant's strategy work: drafts load into its builder and
      // runs open in its analysis (immediately when it is open, or the next time it opens).
      if (block.type === "strategy_draft") {
        const draft = block.draft as { name?: unknown; definition?: unknown };
        if (draft.definition && typeof draft.definition === "object") {
          publishBacktestEvent({ type: "draft", name: typeof draft.name === "string" ? draft.name : "AI strategy", definition: draft.definition as StrategyDefinition, summary: block.summary });
        }
        return;
      }
      if ((block.type === "research_run" && block.data.kind === "backtest") || block.type === "backtest_analysis") {
        const id = block.type === "research_run" ? block.data.id : block.data.backtestId;
        if (pathRef.current.startsWith("/backtest")) openBacktest(id, true, chat);
        else publishBacktestEvent({ type: "run", id });
        return;
      }
      if (block.type === "terminal_command") {
        applyTerminal(block.data, true, chat);
        return;
      }
      if (block.type === "navigate" && block.data.page === "backtest") {
        const { backtestId, replay } = block.data;
        announceAiAction(replay && backtestId ? "Replaying the backtest" : "Opening Backtest", replay && backtestId ? undefined : backtestId ? "Full analysis" : undefined);
        // Kept for the replay of that run, which opens with the analysis.
        if (backtestId && replay) requestRunReplay(replayCommandOf(backtestId, replay));
        if (backtestId) openBacktest(backtestId, true, chat);
        else goTo("backtest", true, chat);
        return;
      }
      if (block.type === "navigate") {
        focusPair(block.data.symbol, block.data.exchange, block.data.timeframe);
        announceAiAction(`Opening ${PAGE_LABEL[block.data.page] ?? "the page"}`, block.data.symbol);
        goTo(block.data.page, true, chat);
      } else if (block.type === "chart_command") {
        applyChart(block.data, true, chat);
      }
    },
    [focusPair, goTo, applyChart, applyTerminal, openBacktest],
  );

  const runTurn = useCallback(
    async (text: string, options: { page?: AppPage; replaceFrom?: string; rework?: Rework; attachments?: AttachmentRef[] } = {}) => {
      const files = options.attachments ?? [];
      // Files alone are a question too (the server asks the same).
      const content = text.trim() || (files.length ? "Explain this." : "");
      if (!content) return null;
      const target = options.page ?? chatPageOf(pathRef.current);
      const existing = chatsRef.current[target];
      if (existing && busyKeys.current.has(existing)) return null;
      const { replaceFrom, rework } = options;
      // Only a saved question of a saved chat can be answered again.
      const cut = replaceFrom && existing ? (threadsRef.current[existing]?.messages ?? []).findIndex((m) => m.id === replaceFrom && m.role === "user") : -1;
      if (replaceFrom && (!existing || !UUID.test(existing) || cut < 0)) return null;
      // A question that never got an answer is not kept by the server: send it again as a new one.
      const serverFrom = replaceFrom && UUID.test(replaceFrom) ? replaceFrom : undefined;
      const stamp = Date.now();
      let chat = existing ?? `new:${target}:${stamp}`;
      if (!existing) setChat(target, chat);
      busyKeys.current.add(chat);
      const localId = `local-${stamp}`;
      // An edited or redone question keeps its files.
      const shown = files.length ? files : replaceFrom && existing ? (threadsRef.current[existing]?.messages[cut]?.attachments ?? []) : [];
      patchThread(chat, (t) => ({
        ...t,
        busy: true,
        messages: [
          ...(replaceFrom ? t.messages.slice(0, cut) : t.messages),
          { id: localId, role: "user", content, blocks: [], final: true, ...(shown.length ? { attachments: shown } : {}) },
          { id: `pending-${stamp}`, role: "assistant", content: "", blocks: [], final: false },
        ],
      }));
      const abort = new AbortController();
      aborts.current.set(chat, abort);
      // Where the user is when they send: a "Review with AI" on Portfolio goes to the AI home's chat
      // but is still about the portfolio they were looking at. Read now: creating the chat below
      // takes a moment, and by then the page has usually changed.
      // Voice chat (or "read replies aloud"): the reply is spoken when it is complete.
      const spoken = wantsSpokenReply();
      if (spoken) spokenTurnStarted();
      // On the Chart page the assistant also gets a picture of the chart as it is now.
      const picture = chatPageOf(pathRef.current) === "chart" ? chartPicture() : null;
      const context: TurnContext = {
        ...contextFor(chatPageOf(pathRef.current), symbolRef.current, intervalRef.current, searchRef.current, tradingRef.current),
        ...(spoken ? { voice: true } : {}),
      };
      let reply = "";
      /** The question's id once the server saved it, and whether any answer came back. */
      let savedId: string | undefined;
      let answered = false;
      let failure: string | undefined;
      let stopped = false;
      try {
        if (!UUID.test(chat)) {
          const id = (await createConversation(target)).id;
          rekey(chat, id);
          chat = id;
          abort.signal.throwIfAborted();
        }
        await streamMessage(
          chat,
          content,
          context,
          (event) => {
            switch (event.type) {
              case "user_message":
                savedId = event.message.id;
                // The saved id, so this question can be edited later; the key keeps the row mounted.
                patchThread(chat, (t) => ({ ...t, messages: t.messages.map((m) => (m.id === localId ? { ...m, id: event.message.id, key: m.key ?? m.id } : m)) }));
                break;
              case "status":
                patchLast(chat, (m) => ({ ...m, activity: event.stage === "tool" ? (ACTIVITY[event.tool ?? ""] ?? "Working") : undefined }));
                break;
              case "delta":
                answered = true;
                reply += event.text;
                patchLast(chat, (m) => ({ ...m, content: m.content + event.text, activity: undefined }));
                break;
              case "block":
                answered = true;
                runBlock(event.block, chat);
                patchLast(chat, (m) => ({ ...m, blocks: [...m.blocks, event.block] }));
                break;
              case "assistant_message": {
                answered = true;
                const saved = fromStored(event.message);
                reply = replyText(saved) || reply;
                // Keeps the streamed reply's key, so its cards aren't remounted (and re-animated).
                patchLast(chat, (m) => ({ ...saved, key: m.key ?? m.id }));
                break;
              }
            }
          },
          abort.signal,
          {
            ...(serverFrom ? { replaceFrom: serverFrom, ...(rework ? { rework } : {}) } : {}),
            ...(picture ? { chartImage: picture } : {}),
            ...(files.length ? { attachments: files.map((f) => f.id) } : {}),
          },
        );
        // A stream that ended without a saved reply (e.g. the connection dropped).
        patchLast(chat, (m) => ({ ...m, final: true }));
      } catch (err) {
        if (abort.signal.aborted) {
          stopped = true;
          patchLast(chat, (m) => ({ ...m, final: true, content: m.content || "Stopped." }));
        } else {
          failure = aiErrorMessage(err);
          const message = failure;
          patchLast(chat, (m) => ({ ...m, final: true, error: message }));
        }
      } finally {
        aborts.current.delete(chat);
        busyKeys.current.delete(chat);
        patchThread(chat, (t) => ({ ...t, busy: false }));
      }
      if ((failure || stopped) && savedId && !answered) {
        // Nothing was answered, so the server dropped the question: it is unsaved again, and
        // Try again or Edit sends it as a new question.
        const id = savedId;
        patchThread(chat, (t) => ({ ...t, messages: t.messages.map((m) => (m.id === id ? { ...m, id: localId } : m)) }));
      }
      if (serverFrom && (failure || stopped)) {
        // The server kept the chat as it was (plus any part of the reply it saved): show that.
        const key = chat;
        conversationMessages(key).then(
          (messages) => patchThread(key, (t) => ({ ...t, messages })),
          () => undefined,
        );
        if (failure) toast({ tone: "error", title: rework ? "Couldn't redo the answer" : "Couldn't send the edited question", description: failure });
      }
      if (spoken) void replyFinished(failure || stopped ? null : reply, failure);
      return { ok: !failure && !stopped, text: reply, ...(failure ? { error: failure } : {}) };
    },
    [patchThread, patchLast, rekey, runBlock, setChat, toast],
  );

  const send = useCallback(
    (text: string, options?: { page?: AppPage; attachments?: AttachmentRef[] }) => runTurn(text, { page: options?.page, attachments: options?.attachments }),
    [runTurn],
  );
  const resend = useCallback((questionId: string, text: string, rework?: Rework) => runTurn(text, { replaceFrom: questionId, rework }), [runTurn]);

  // Voice chat sends what it heard to the chat of the page on screen.
  useEffect(() => bindVoiceSend((heard) => send(heard).then((result) => result !== null)), [send]);

  const stop = useCallback(() => {
    const key = chatsRef.current[chatPageOf(pathRef.current)];
    if (key) aborts.current.get(key)?.abort();
  }, []);

  const newChat = useCallback(() => {
    const here = chatPageOf(pathRef.current);
    abortIfHidden(chatsRef.current[here], here);
    setChat(here, undefined);
  }, [abortIfHidden, setChat]);

  const openConversation = useCallback(
    (id: string, page?: AppPage) => {
      const here = page ?? chatPageOf(pathRef.current);
      const current = chatsRef.current[here];
      if (current === id) return;
      abortIfHidden(current, here);
      setChat(here, id);
    },
    [abortIfHidden, setChat],
  );

  const forget = useCallback(
    (id: string) => {
      aborts.current.get(id)?.abort();
      for (const [p, k] of Object.entries(chatsRef.current)) if (k === id) setChat(p as AppPage, undefined);
      setThreads(({ [id]: _gone, ...rest }) => rest);
    },
    [setChat],
  );

  const actionsFor = useCallback(
    (messageId: string): BlockActions => ({
      openPair: (pair, timeframe) => {
        focusPair(pair, undefined, timeframe);
        goTo("chart");
      },
      drawLevels: (pair, levels) => {
        if (refusedByReplay()) return;
        const upper = pair.toUpperCase();
        const drawings = levelDrawings(levels);
        focusPair(upper);
        goTo("chart");
        applyChartChange({ symbol: upper, drawings });
        toast({ tone: "success", title: `Drew ${drawings.length} level${drawings.length === 1 ? "" : "s"} on ${upper}`, description: "Select a line to move or delete it." });
      },
      ask: (prompt) => void send(prompt),
      saveDraft: async (draftId) => {
        const conversation = chatsRef.current[chatPageOf(pathRef.current)];
        if (!conversation || !UUID.test(conversation)) return "Save failed: this chat isn't saved yet.";
        try {
          await saveStrategyDraft(conversation, messageId, draftId);
          return null;
        } catch (err) {
          return aiErrorMessage(err);
        }
      },
      applyChart: (data) => applyChart(data),
      openPage: (target, pair) => {
        if (pair) focusPair(pair);
        goTo(target);
      },
      openBacktest: (id) => openBacktest(id),
    }),
    [focusPair, goTo, refusedByReplay, toast, send, applyChart, openBacktest],
  );

  const thread = activeKey ? threads[activeKey] : undefined;
  const conversationId = activeKey && UUID.test(activeKey) ? activeKey : null;
  const messages = thread?.messages ?? NO_MESSAGES;
  const loading = thread?.loading ?? false;
  const busy = thread?.busy ?? false;
  const data = useMemo<AiChatData>(() => ({ page, conversationId, messages, loading, busy }), [page, conversationId, messages, loading, busy]);
  const actions = useMemo<AiChatActions>(
    () => ({ send, resend, stop, newChat, openConversation, forget, actionsFor, applyChart: (d, byAi) => applyChart(d, byAi) }),
    [send, resend, stop, newChat, openConversation, forget, actionsFor, applyChart],
  );

  return (
    <AiChatActionsContext.Provider value={actions}>
      <AiChatDataContext.Provider value={data}>{children}</AiChatDataContext.Provider>
    </AiChatActionsContext.Provider>
  );
}

/** Just the callbacks; never re-renders while a reply streams. */
export function useAiActions(): AiChatActions {
  const ctx = useContext(AiChatActionsContext);
  if (!ctx) throw new Error("useAiActions must be used inside AiChatProvider");
  return ctx;
}

/** Messages and state plus the callbacks, for the chat views themselves. */
export function useAiChat(): AiChatState {
  const data = useContext(AiChatDataContext);
  const actions = useAiActions();
  if (!data) throw new Error("useAiChat must be used inside AiChatProvider");
  return useMemo(() => ({ ...data, ...actions }), [data, actions]);
}

/** The text of a saved reply: its content, or its markdown blocks when the content is empty. */
function replyText(m: ChatMessage): string {
  if (m.content.trim()) return m.content;
  return m.blocks.map((b) => (b.type === "markdown" ? b.text : "")).filter(Boolean).join("\n\n");
}

/** What the assistant is doing while a tool runs. */
export const ACTIVITY: Record<string, string> = {
  get_app_guide: "Checking the app guide",
  search_symbols: "Looking up pairs",
  get_tickers: "Fetching live prices",
  get_top_movers: "Scanning the market",
  analyze_market: "Analyzing the chart",
  show_chart: "Drawing a chart",
  control_chart: "Working on your chart",
  track_range: "Marking the range to watch",
  open_page: "Opening the page",
  draft_strategy: "Drafting a strategy",
  run_backtest: "Running a backtest",
  load_tools: "Getting the right tools",
  control_terminal: "Working on your terminal",
  get_trading_account: "Reading your paper account",
  place_paper_order: "Placing a paper order",
  cancel_paper_orders: "Cancelling paper orders",
  close_paper_position: "Closing the position",
  replay_backtest: "Starting the replay",
  analyze_backtest: "Analyzing the backtest",
  get_backtest: "Reading the backtest",
  list_backtests: "Looking up your backtests",
  list_strategies: "Looking up your strategies",
  get_strategy: "Reading the strategy",
  get_backtesting_capabilities: "Checking what can be tested",
  resolve_backtest_period: "Working out the test dates",
  research_web: "Researching the web",
  get_my_holdings: "Reading your holdings",
  remember: "Saving a note",
  search_forex_knowledge: "Searching the forex library",
  web_search: "Searching the web",
  read_webpage: "Reading a web page",
};
