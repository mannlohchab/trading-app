// The Chart page: our charting terminal (public/terminal, in a frame at /terminal/?embed=1) with the
// panels around it: the order ticket, the docked TradingGurukul AI, the tool dock (watchlist, order
// book, alerts, flow radar, objects, journal, and the terminal's own details, calendar, news,
// screener and script editor), the paper-trading blotter, active tracking and the AI button over the
// chart. The terminal and the app share the pair, timeframe and theme (app/lib/terminal-bridge).
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Route } from "./+types/chart";
import { AiPanel } from "../components/ai/AiPanel";
import { TrackingEngine, TrackingToggle } from "../components/chart/ActiveTracking";
import { TradeFocusPill, useFocusedTrade } from "../components/chart/TradeFocusPill";
import { ChartAiBubble } from "../components/shell/AiBubble";
import { BottomPanel } from "../components/BottomPanel";
import { OrderForm } from "../components/OrderForm";
import { AlertsPanel } from "../components/panels/AlertsPanel";
import { FlowRadarPanel } from "../components/panels/FlowRadarPanel";
import { JournalPanel } from "../components/panels/JournalPanel";
import { ObjectsPanel } from "../components/panels/ObjectsPanel";
import { OrderBookPanel } from "../components/panels/OrderBookPanel";
import { WatchlistPanel } from "../components/panels/WatchlistPanel";
import { RightDock, type TerminalTool } from "../components/RightDock";
import { ShortcutsDialog } from "../components/ShortcutsDialog";
import { Splitter } from "../components/ui/Splitter";
import { useToast } from "../components/ui/Toast";
import { useAlertEngine } from "../lib/alerts";
import { formatPrice, formatQty } from "../lib/format";
import {
  BOTH_PANELS_MIN_WIDTH,
  DEFAULT_LAYOUT,
  LIMITS,
  toggleDockTool,
  toggleSidePanel,
  useTerminalLayout,
  type DockTool,
  type SidePanel,
} from "../lib/layout";
import { EXCHANGE, exchangeOf, registerExchange } from "../lib/api/market";
import { setOrderDraft } from "../lib/order-draft";
import { pushNotification } from "../lib/notifications";
import { useShortcuts, type Shortcut } from "../lib/shortcuts";
import { connectAssistant } from "../lib/terminal-bridge/agent";
import { connectHost, type HostTrading } from "../lib/terminal-bridge/host";
import { feedLiquidity } from "../lib/terminal-bridge/liquidity";
import { attachTerminal, clearRequestedTimeframe, currentTerminal, requestedTimeframe, useTerminal, withTerminal, type TerminalApp, type TerminalCell, type TerminalPanels } from "../lib/terminal-bridge/bridge";
import { fromTerminalExchange, fromTerminalTf, toTerminalKey, toTerminalTf } from "../lib/terminal-bridge/convert";
import { currentTheme, onThemeChange, setPreference } from "../lib/theme";
import { useQuote, useTradingStore } from "../lib/trading-store";
import type { Interval, Side } from "../lib/types";

export function meta({}: Route.MetaArgs) {
  return [
    { title: "Chart — TradingGurukul" },
    { name: "description", content: "Charting terminal with live forex, crypto and NSE prices, paper trading and TradingGurukul AI" },
  ];
}

export default function ChartPage() {
  return <Terminal />;
}

function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mql = window.matchMedia(query);
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => true,
  );
}

function useWindowHeight(): number {
  return useSyncExternalStore(
    (onChange) => {
      window.addEventListener("resize", onChange);
      return () => window.removeEventListener("resize", onChange);
    },
    () => window.innerHeight,
    () => 900,
  );
}

const NO_PANELS: TerminalPanels = { right: null, bottom: null };

function Terminal() {
  const [layout, setLayout] = useTerminalLayout();
  const { symbol, setOrderSideFocus } = useTradingStore();
  const [replaying, setReplaying] = useState(false);
  const canTrade = !replaying && [EXCHANGE, "FOREX"].includes(exchangeOf(symbol));
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [termPanels, setTermPanels] = useState<TerminalPanels>(NO_PANELS);
  /** Both side panels fit next to the chart. */
  const wide = useMediaQuery(`(min-width: ${BOTH_PANELS_MIN_WIDTH}px)`);
  const blotterMax = Math.max(LIMITS.blotterHeight[0], Math.min(LIMITS.blotterHeight[1], Math.round(useWindowHeight() * 0.6)));

  const setPanel = (panel: SidePanel, open: boolean) => setLayout((l) => toggleSidePanel(l, panel, open, wide));
  /** The page's tool panel and the terminal's right panel share the space beside the chart: one at a time. */
  const setTool = (tool: DockTool) => {
    setLayout((l) => toggleDockTool(l, tool, wide));
    const t = currentTerminal();
    if (t?.rightOpen) void t.openRight(null);
  };
  const openTool = (tool: DockTool) => {
    if (layout.dockTool !== tool) setTool(tool);
  };
  const toggleTrade = () => {
    const terminal = currentTerminal();
    const cell = terminal?.activeCell;
    const drawing = !layout.orderOpen && cell?.drawings.selected();
    if (terminal && cell && drawing && !drawing.hidden && (drawing.tool === "long" || drawing.tool === "short")) {
      terminal.planToTicket(cell, drawing);
      return;
    }
    setPanel("order", !layout.orderOpen);
  };
  const openTicket = (side: Side) => {
    if (!canTrade) return;
    setOrderSideFocus(side);
    setPanel("order", true);
  };
  const onTerminalTool = (tool: TerminalTool) =>
    withTerminal((t) => {
      const open = t.rightOpen !== tool;
      void t.openRight(open ? tool : null);
      if (open) setLayout({ dockTool: null });
    });

  /** The terminal asked for one of the page's panels (a chart menu, its panel list). */
  const hostPanel = useRef<(id: string) => void>(() => {});
  hostPanel.current = (id: string) => {
    if (id === "trade" && canTrade) setPanel("order", true);
    else if (id === "ai") setPanel("ai", true);
    else if (id === "watchlist" || id === "alerts" || id === "objects") openTool(id);
    else if (id === "depth") openTool("book");
    else if (id === "paper") setLayout({ blotterOpen: true });
  };

  // Narrowing the window with both panels open keeps the one opened last (the trade ticket).
  useEffect(() => {
    if (!wide && layout.aiOpen && layout.orderOpen) setLayout({ aiOpen: false });
  }, [wide, layout.aiOpen, layout.orderOpen, setLayout]);

  const panelShortcuts = useMemo<Shortcut[]>(
    () => [
      { id: "help", keys: "?", description: "Show keyboard shortcuts", group: "General", run: () => setShortcutsOpen(true) },
      ...(canTrade ? [
        { id: "panel.trade", keys: "Shift+T", description: "Trade panel", group: "Panels", run: () => setPanel("order", !layout.orderOpen) },
        { id: "panel.buy", keys: "Shift+B", description: "Buy ticket", group: "Panels", run: () => openTicket("buy") },
        { id: "panel.sell", keys: "Shift+S", description: "Sell ticket", group: "Panels", run: () => openTicket("sell") },
      ] satisfies Shortcut[] : []),
      { id: "panel.ai", keys: "Shift+A", description: "AI assistant", group: "Panels", run: () => setPanel("ai", !layout.aiOpen) },
      { id: "panel.watchlist", keys: "Shift+W", description: "Watchlist", group: "Panels", run: () => setTool("watchlist") },
      { id: "panel.book", keys: "Shift+D", description: "Order book & time and sales", group: "Panels", run: () => setTool("book") },
      { id: "panel.alerts", keys: "Shift+L", description: "Price alerts", group: "Panels", run: () => setTool("alerts") },
      { id: "panel.flow", keys: "Shift+R", description: "Flow radar", group: "Panels", run: () => setTool("flow") },
      { id: "panel.objects", keys: "Shift+O", description: "Objects & data window", group: "Panels", run: () => setTool("objects") },
      { id: "panel.journal", keys: "Shift+J", description: "Trade journal", group: "Panels", run: () => setTool("journal") },
      {
        id: "panel.blotter",
        keys: "Shift+P",
        description: "Paper trading blotter",
        group: "Panels",
        run: () => setLayout((l) => ({ ...l, blotterOpen: !l.blotterOpen })),
      },
    ],
    // setPanel/setTool/openTicket only close over `wide` and stable setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layout.orderOpen, layout.aiOpen, wide, canTrade],
  );
  useShortcuts(panelShortcuts);

  const side = (
    <>
      {layout.aiOpen && (
        <SidePanelFrame
          label="Resize AI assistant"
          width={layout.aiWidth}
          limits={LIMITS.aiWidth}
          defaultWidth={DEFAULT_LAYOUT.aiWidth}
          onWidth={(aiWidth) => setLayout({ aiWidth })}
        >
          <AiPanel onClose={() => setPanel("ai", false)} />
        </SidePanelFrame>
      )}
      {canTrade && layout.orderOpen && (
        <SidePanelFrame
          label="Resize trade panel"
          tradeTicket
          width={layout.orderWidth}
          limits={LIMITS.orderWidth}
          defaultWidth={DEFAULT_LAYOUT.orderWidth}
          onWidth={(orderWidth) => setLayout({ orderWidth })}
        >
          <OrderForm onClose={() => {
            setPanel("order", false);
            document.getElementById("chart-trade-button")?.focus();
          }} />
        </SidePanelFrame>
      )}
      {layout.dockTool && layout.dockTool !== "community" && (
        <SidePanelFrame
          label="Resize tool panel"
          width={layout.dockWidth}
          limits={LIMITS.dockWidth}
          defaultWidth={DEFAULT_LAYOUT.dockWidth}
          onWidth={(dockWidth) => setLayout({ dockWidth })}
        >
          {layout.dockTool === "watchlist" && <WatchlistPanel onClose={() => setTool("watchlist")} />}
          {layout.dockTool === "book" && <OrderBookPanel onClose={() => setTool("book")} />}
          {layout.dockTool === "alerts" && <AlertsPanel onClose={() => setTool("alerts")} />}
          {layout.dockTool === "flow" && <FlowRadarPanel onClose={() => setTool("flow")} />}
          {layout.dockTool === "objects" && <ObjectsPanel onClose={() => setTool("objects")} />}
          {layout.dockTool === "journal" && <JournalPanel onClose={() => setTool("journal")} />}
        </SidePanelFrame>
      )}
      <RightDock
        tradeOpen={canTrade && layout.orderOpen}
        onToggleTrade={canTrade ? toggleTrade : undefined}
        aiOpen={layout.aiOpen}
        onToggleAi={() => setPanel("ai", !layout.aiOpen)}
        dockTool={layout.dockTool}
        onToggleTool={setTool}
        onShowShortcuts={() => setShortcutsOpen(true)}
        terminalPanels={termPanels}
        onTerminalTool={onTerminalTool}
      />
    </>
  );

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-ex-bg">
      <div className="relative flex min-h-0 flex-1">
        <ChartFrame
          aiDocked={layout.aiOpen}
          onToggleAi={(open) => setPanel("ai", open)}
          onHostPanel={(id) => hostPanel.current(id)}
          onPanels={setTermPanels}
          onTrade={() => { if (canTrade) setPanel("order", true); }}
          onReplay={setReplaying}
          ticketOpen={canTrade && layout.orderOpen}
        />
        {side}
      </div>
      <div className="relative shrink-0">
        {layout.blotterOpen && (
          <Splitter
            axis="y"
            grow="up"
            label="Resize paper trading panel"
            value={Math.min(layout.blotterHeight, blotterMax)}
            min={LIMITS.blotterHeight[0]}
            max={blotterMax}
            defaultValue={DEFAULT_LAYOUT.blotterHeight}
            onChange={(blotterHeight) => setLayout({ blotterHeight })}
            className="top-0"
          />
        )}
        <BottomPanel
          open={layout.blotterOpen}
          onToggle={() => setLayout((l) => ({ ...l, blotterOpen: !l.blotterOpen }))}
          height={Math.min(layout.blotterHeight, blotterMax)}
          tab={layout.blotterTab}
          onTabChange={(blotterTab) => setLayout({ blotterTab })}
          thisPair={layout.blotterThisPair}
          onThisPairChange={(blotterThisPair) => setLayout({ blotterThisPair })}
          summaryShown={layout.accountSummary}
          onSummaryShownChange={(accountSummary) => setLayout({ accountSummary })}
        />
      </div>
      <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      <ConnectionWatcher />
      <AlertEngine />
      <TrackingEngine />
      <FillNotifier />
    </div>
  );
}

/**
 * Our terminal in a frame, kept in step with the app: the pair and timeframe (either side can change
 * them), the theme, and the page's panels and shortcuts while the chart has the keyboard. The AI
 * button and the tracking button sit over the chart area.
 */
function ChartFrame({
  aiDocked,
  onToggleAi,
  onHostPanel,
  onPanels,
  onTrade,
  onReplay,
  ticketOpen,
}: {
  aiDocked: boolean;
  onToggleAi: (open: boolean) => void;
  onHostPanel: (id: string) => void;
  onPanels: (panels: TerminalPanels) => void;
  /** An order was started on the chart: the ticket is filled in and should be on screen. */
  onTrade: () => void;
  onReplay: (replaying: boolean) => void;
  ticketOpen: boolean;
}) {
  const { symbol, setSymbol, interval, setInterval: setChartInterval, positions, openOrders, stopOrders, fills, closePosition, cancelOrder } = useTradingStore();
  const frame = useRef<HTMLIFrameElement>(null);
  const symbolNow = useRef(symbol);
  symbolNow.current = symbol;
  // The first pair goes in the address; later ones are switched in place, without reloading the terminal.
  const [asked] = useState(requestedTimeframe);
  const [src] = useState(() => `/terminal/?embed=1&symbol=${encodeURIComponent(toTerminalKey(symbol, exchangeOf(symbol)))}${asked ? `&tf=${asked}` : ""}`);
  const t = useTerminal();
  const accountId = useTradingStore().account?.id;
  const accountIdNow = useRef(accountId);
  accountIdNow.current = accountId;
  /** What the terminal's active chart shows, as far as this page knows: neither side echoes the other. */
  const shown = useRef<{ symbol: string; interval: Interval | null }>({ symbol, interval: null });
  /** The terminal's own timeframe ("2H", "15s"…), which the app may have no interval for. */
  const [terminalTf, setTerminalTf] = useState<string | null>(null);
  const [replaying, setReplaying] = useState(false);
  const area = useChartArea(t);
  const dialogOpen = useTerminalDialog(t);
  const handlers = useRef({ onHostPanel, onPanels, onTrade, onReplay, ticketOpen });
  handlers.current = { onHostPanel, onPanels, onTrade, onReplay, ticketOpen };
  const trading = useRef<HostTrading>(null!);
  const overlay = useRef<HTMLDivElement>(null);
  const { trade: focused, hidden: focusHidden, view: focusView } = useFocusedTrade();
  trading.current = { positions, working: [...openOrders, ...stopOrders], fills, closePosition, cancelOrder, focus: focused && { trade: focused, hidden: focusHidden, view: focusView } };

  useEffect(() => {
    const el = frame.current;
    return el ? attachTerminal(el) : undefined;
  }, []);

  // The terminal → the app.
  useEffect(() => {
    if (!t) return;
    const follow = (cell: TerminalCell | null) => {
      if (!cell || cell !== t.activeCell || !cell.ins?.symbol) return;
      const next = cell.ins.symbol;
      if (cell.ins.exch) registerExchange(next, fromTerminalExchange(cell.ins.exch));
      setTerminalTf(cell.tf);
      const iv = fromTerminalTf(cell.tf);
      if (next !== shown.current.symbol) {
        shown.current.symbol = next;
        setSymbol(next);
      }
      if (iv && iv !== shown.current.interval) {
        shown.current.interval = iv;
        setChartInterval(iv);
      }
    };
    follow(t.activeCell);
    const replayChanged = (active: boolean) => {
      setReplaying(active);
      handlers.current.onReplay(active);
    };
    replayChanged(!!t.replay);
    onPanels({ right: t.rightOpen ?? null, bottom: null });
    if (t.theme !== currentTheme()) t.setTheme(currentTheme());
    const win = t.activeCell?.el.ownerDocument.defaultView;
    const offs = [
      t.on("symbol", follow),
      t.on("active", follow),
      t.on("replay", replayChanged),
      t.on("hostpanel", (id) => handlers.current.onHostPanel(id)),
      t.on("hosttrade", (o) => {
        if (t.replay || (o.follow && !handlers.current.ticketOpen)) return;
        setOrderDraft({ symbol: o.key.slice(o.key.indexOf(":") + 1), side: o.side, type: o.type, ...(o.price ? { price: o.price } : {}), stopLoss: o.stopLoss, takeProfit: o.takeProfit, suggested: o.suggested });
        handlers.current.onTrade();
      }),
      t.on("panels", (p) => handlers.current.onPanels(p)),
      // The page's shortcuts (Shift+T, ?…) while the chart has the keyboard.
      t.on("hostkey", (k) => window.dispatchEvent(new KeyboardEvent("keydown", { ...k, bubbles: true, cancelable: true }))),
      // A click on the chart closes the page's open menus.
      t.on("hostpointer", () => document.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))),
      t.on("theme", (theme) => {
        if (theme !== currentTheme()) setPreference(theme);
      }),
      onThemeChange((theme) => {
        if (t.theme !== theme) t.setTheme(theme);
      }),
    ];
    // Leaving the page (or reloading) saves the terminal's workspace, as closing its tab would.
    const save = () => void t.saveNow();
    win?.addEventListener("pagehide", save);
    return () => {
      offs.forEach((off) => off());
      win?.removeEventListener("pagehide", save);
      save();
    };
  }, [t, setSymbol, setChartInterval, onPanels]);

  // The assistant works on the terminal's charts. A timeframe it asked for while the frame was
  // already starting is not in the address, so it is set now.
  useEffect(() => {
    if (!t) return;
    const late = requestedTimeframe();
    clearRequestedTimeframe();
    if (late && late !== asked) t.openSymbol(toTerminalKey(symbolNow.current, exchangeOf(symbolNow.current)), late);
    /** Where the page's own controls (the trade bar, the assistant's button) lie over the terminal. */
    const coverRects = () => {
      const at = frame.current?.getBoundingClientRect();
      if (!at) return [];
      return [...(overlay.current?.querySelectorAll("[data-chart-cover]") ?? [])].map((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x - at.x, y: r.y - at.y, w: r.width, h: r.height };
      });
    };
    const hosted = (): HostTrading => {
      const { focus, ...rest } = trading.current;
      return { ...rest, focus: focus && { ...focus, covers: coverRects() }, accountId: accountIdNow.current };
    };
    const stops = [connectAssistant(t), feedLiquidity(t), connectHost(t, hosted)];
    return () => stops.forEach((stop) => stop());
  }, [t, asked]);

  // Positions, orders and fills on the chart follow the paper account.
  useEffect(() => t?.emit("paper", { event: "local" }), [t, positions, openOrders, stopOrders, fills, focused, focusHidden, focusView]);

  // The app → the terminal: a pair or interval chosen elsewhere (the watchlist, the blotter, the AI).
  useEffect(() => {
    if (!t?.activeCell) return;
    const s = shown.current;
    const symbolChanged = symbol !== s.symbol;
    const intervalChanged = s.interval !== null && interval !== s.interval;
    if (!symbolChanged && !intervalChanged) return;
    // A replay keeps its pair and timeframe until it ends: the app goes back to them.
    if (t.replay) {
      if (symbolChanged) setSymbol(s.symbol);
      if (intervalChanged) setChartInterval(s.interval!);
      return;
    }
    s.symbol = symbol;
    if (intervalChanged) s.interval = interval;
    const tf = intervalChanged ? toTerminalTf(interval) : undefined;
    if (symbolChanged) t.openSymbol(toTerminalKey(symbol, exchangeOf(symbol)), tf);
    else if (tf) void t.setTf(t.activeCell, tf);
  }, [t, symbol, interval, setSymbol, setChartInterval]);

  // Tracking watches the app's intervals; on a timeframe the app has no interval for, it waits.
  // A replay shows the past, so there is nothing to watch.
  const trackable = !replaying && (terminalTf === null || fromTerminalTf(terminalTf) !== null);

  return (
    <div className="relative min-w-0 flex-1">
      <iframe ref={frame} src={src} title="Chart" className="block h-full w-full border-0 bg-ex-bg" />
      {area && (
        <div ref={overlay} className={`pointer-events-none absolute ${dialogOpen ? "hidden" : ""}`} style={{ left: area.left, top: area.top, width: area.width, height: area.height }}>
          <ChartAiBubble docked={aiDocked} onToggle={onToggleAi}>
            {trackable && <TrackingToggle />}
          </ChartAiBubble>
          {!replaying && <TradeFocusPill trade={focused} hidden={focusHidden} />}
        </div>
      )}
    </div>
  );
}

/** Where the terminal's charts are inside the frame (below its toolbar, right of its drawing tools). */
function useChartArea(t: TerminalApp | null) {
  const [rect, setRect] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  useEffect(() => {
    const doc = t?.activeCell?.el.ownerDocument;
    const grid = doc?.getElementById("grid");
    const win = doc?.defaultView as (Window & typeof globalThis) | null | undefined;
    if (!doc || !grid || !win) {
      setRect(null);
      return;
    }
    const measure = () => {
      const r = grid.getBoundingClientRect();
      setRect((old) => (old && old.left === r.left && old.top === r.top && old.width === r.width && old.height === r.height ? old : { left: r.left, top: r.top, width: r.width, height: r.height }));
    };
    const ro = new win.ResizeObserver(measure);
    ro.observe(grid);
    ro.observe(doc.documentElement);
    measure();
    return () => ro.disconnect();
  }, [t]);
  return rect;
}

/** One of the terminal's own dialogs is open: nothing of the page may lie over it. */
function useTerminalDialog(t: TerminalApp | null): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const body = t?.activeCell?.el.ownerDocument.body;
    if (!body) return;
    const check = () => setOpen(body.querySelector(":scope > .modal-back") !== null);
    const observer = new MutationObserver(check);
    observer.observe(body, { childList: true });
    check();
    return () => {
      observer.disconnect();
      setOpen(false);
    };
  }, [t]);
  return open;
}

/** Runs the price-alert engine for the whole terminal (alerts fire with the panel closed). */
function AlertEngine() {
  useAlertEngine();
  return null;
}

/** Pushes a notification for each fill that lands while the terminal is open. */
function FillNotifier() {
  const { fills, accountStatus } = useTradingStore();
  const seen = useRef<Set<string> | null>(null);

  useEffect(() => {
    if (accountStatus === "loading") return;
    if (seen.current === null) {
      // First settled load: existing fills are history, not news.
      seen.current = new Set(fills.map((f) => f.id));
      return;
    }
    for (const fill of fills) {
      if (seen.current.has(fill.id)) continue;
      seen.current.add(fill.id);
      pushNotification({
        kind: "fill",
        title: `${fill.side === "buy" ? "Bought" : "Sold"} ${formatQty(fill.size)} ${fill.symbol}`,
        body: `Filled at ${formatPrice(fill.price)}`,
      });
    }
  }, [fills, accountStatus]);

  return null;
}

/** A side panel docked beside the chart, with a drag handle on its left edge. */
function SidePanelFrame({
  label,
  width,
  limits,
  defaultWidth,
  onWidth,
  children,
  tradeTicket = false,
}: {
  label: string;
  width: number;
  tradeTicket?: boolean;
  limits: readonly [number, number];
  defaultWidth: number;
  onWidth: (width: number) => void;
  children: ReactNode;
}) {
  return (
    <aside className={`panel-lg relative flex shrink-0 flex-col border-l border-ex-border bg-ex-panel ${tradeTicket ? "max-md:absolute max-md:inset-y-0 max-md:right-14 max-md:z-20 max-md:max-w-[calc(100%_-_3.5rem)]" : ""}`}
      style={{ width }}>
      <Splitter
        axis="x"
        grow="left"
        label={label}
        value={width}
        min={limits[0]}
        max={limits[1]}
        defaultValue={defaultWidth}
        onChange={onWidth}
        className={`left-0 ${tradeTicket ? "max-md:hidden" : ""}`}
      />
      {children}
    </aside>
  );
}

/** Tells the user when live prices stop (after a grace period) and when they come back. */
function ConnectionWatcher() {
  const { live } = useQuote();
  const { symbol } = useTradingStore();
  const { toast } = useToast();
  const wasLive = useRef(false);
  const warned = useRef(false);
  // Only crypto ticks every second. A forex quote arrives about once a minute (and not at all at the
  // weekend), so a quiet stretch there is normal, not a lost connection.
  const streams = exchangeOf(symbol) === EXCHANGE;

  // A new pair starts over: the last one having been live says nothing about this one.
  useEffect(() => {
    wasLive.current = false;
    if (warned.current) toast({ id: "connection", tone: "info", title: "Prices refresh every few seconds", duration: 1 });
    warned.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol]);

  useEffect(() => {
    if (!streams) return;
    if (live) {
      if (warned.current) toast({ id: "connection", tone: "success", title: "Live prices restored" });
      warned.current = false;
      wasLive.current = true;
      return;
    }
    if (!wasLive.current) return;
    const t = window.setTimeout(() => {
      warned.current = true;
      toast({
        id: "connection",
        tone: "error",
        title: "Live prices delayed",
        description: "Reconnecting… Prices refresh every few seconds meanwhile.",
        duration: 0,
      });
    }, 5000);
    return () => window.clearTimeout(t);
  }, [live, streams, toast]);

  return null;
}
