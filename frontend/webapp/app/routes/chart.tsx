import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Route } from "./+types/chart";
import { AiPanel } from "../components/ai/AiPanel";
import { TrackingEngine, TrackingToggle } from "../components/chart/ActiveTracking";
import { ChartAiBubble } from "../components/shell/AiBubble";
import { BottomPanel } from "../components/BottomPanel";
import { OrderForm } from "../components/OrderForm";
import { AlertsPanel } from "../components/panels/AlertsPanel";
import { CommunityPanel } from "../components/panels/CommunityPanel";
import { FlowRadarPanel } from "../components/panels/FlowRadarPanel";
import { JournalPanel } from "../components/panels/JournalPanel";
import { ObjectsPanel } from "../components/panels/ObjectsPanel";
import { OrderBookPanel } from "../components/panels/OrderBookPanel";
import { WatchlistPanel } from "../components/panels/WatchlistPanel";
import { RightDock } from "../components/RightDock";
import { ShortcutsDialog } from "../components/ShortcutsDialog";
import { ToolbarSession } from "../components/TopNav";
import { TradingChart } from "../components/chart/TradingChart";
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
import { EXCHANGE, exchangeOf } from "../lib/api/market";
import { pushNotification } from "../lib/notifications";
import { useShortcuts, type Shortcut } from "../lib/shortcuts";
import { useQuote, useTradingStore } from "../lib/trading-store";
import type { Side } from "../lib/types";

export function meta({}: Route.MetaArgs) {
  return [
    { title: "Chart — TradingGurukul" },
    { name: "description", content: "Paper trading terminal with live forex and crypto prices" },
  ];
}

/** The trading terminal. Auth, toasts, market data and the AI chat come from the app layout. */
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

function Terminal() {
  const [layout, setLayout] = useTerminalLayout();
  const { setOrderSideFocus } = useTradingStore();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  /** Both side panels fit next to the chart. */
  const wide = useMediaQuery(`(min-width: ${BOTH_PANELS_MIN_WIDTH}px)`);
  const blotterMax = Math.max(LIMITS.blotterHeight[0], Math.min(LIMITS.blotterHeight[1], Math.round(useWindowHeight() * 0.6)));

  const setPanel = (panel: SidePanel, open: boolean) => setLayout((l) => toggleSidePanel(l, panel, open, wide));
  const setTool = (tool: DockTool) => setLayout((l) => toggleDockTool(l, tool, wide));
  const openTicket = (side: Side) => {
    setOrderSideFocus(side);
    setPanel("order", true);
  };

  // Narrowing the window with both panels open keeps the one opened last (the trade ticket).
  useEffect(() => {
    if (!wide && layout.aiOpen && layout.orderOpen) setLayout({ aiOpen: false });
  }, [wide, layout.aiOpen, layout.orderOpen, setLayout]);

  const panelShortcuts = useMemo<Shortcut[]>(
    () => [
      { id: "help", keys: "?", description: "Show keyboard shortcuts", group: "General", run: () => setShortcutsOpen(true) },
      { id: "panel.trade", keys: "Shift+T", description: "Trade panel", group: "Panels", run: () => setPanel("order", !layout.orderOpen) },
      { id: "panel.buy", keys: "Shift+B", description: "Buy ticket", group: "Panels", run: () => openTicket("buy") },
      { id: "panel.sell", keys: "Shift+S", description: "Sell ticket", group: "Panels", run: () => openTicket("sell") },
      { id: "panel.ai", keys: "Shift+A", description: "AI assistant", group: "Panels", run: () => setPanel("ai", !layout.aiOpen) },
      { id: "panel.watchlist", keys: "Shift+W", description: "Watchlist", group: "Panels", run: () => setTool("watchlist") },
      { id: "panel.book", keys: "Shift+D", description: "Order book & time and sales", group: "Panels", run: () => setTool("book") },
      { id: "panel.alerts", keys: "Shift+L", description: "Price alerts", group: "Panels", run: () => setTool("alerts") },
      { id: "panel.flow", keys: "Shift+R", description: "Flow radar", group: "Panels", run: () => setTool("flow") },
      { id: "panel.objects", keys: "Shift+O", description: "Objects & data window", group: "Panels", run: () => setTool("objects") },
      { id: "panel.journal", keys: "Shift+J", description: "Trade journal", group: "Panels", run: () => setTool("journal") },
      { id: "panel.community", keys: "Shift+C", description: "Community", group: "Panels", run: () => setTool("community") },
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
    [layout.orderOpen, layout.aiOpen, wide],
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
      {layout.orderOpen && (
        <SidePanelFrame
          label="Resize trade panel"
          width={layout.orderWidth}
          limits={LIMITS.orderWidth}
          defaultWidth={DEFAULT_LAYOUT.orderWidth}
          onWidth={(orderWidth) => setLayout({ orderWidth })}
        >
          <OrderForm onClose={() => setPanel("order", false)} />
        </SidePanelFrame>
      )}
      {layout.dockTool && (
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
          {layout.dockTool === "community" && <CommunityPanel onClose={() => setTool("community")} />}
        </SidePanelFrame>
      )}
      <RightDock
        orderOpen={layout.orderOpen}
        onToggleOrder={() => setPanel("order", !layout.orderOpen)}
        aiOpen={layout.aiOpen}
        onToggleAi={() => setPanel("ai", !layout.aiOpen)}
        blotterOpen={layout.blotterOpen}
        onToggleBlotter={() => setLayout((l) => ({ ...l, blotterOpen: !l.blotterOpen }))}
        dockTool={layout.dockTool}
        onToggleTool={setTool}
        onShowShortcuts={() => setShortcutsOpen(true)}
      />
    </>
  );

  const below = (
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
      />
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-ex-bg">
      <TradingChart
        toolbarEnd={
          <ToolbarSession
            orderOpen={layout.orderOpen}
            onToggleOrder={() => setPanel("order", !layout.orderOpen)}
            onShowShortcuts={() => setShortcutsOpen(true)}
          />
        }
        onTrade={() => setPanel("order", true)}
        overlay={
          <ChartAiBubble docked={layout.aiOpen} onToggle={(open) => setPanel("ai", open)}>
            <TrackingToggle />
          </ChartAiBubble>
        }
        side={side}
        below={below}
      />
      <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      <ConnectionWatcher />
      <AlertEngine />
      <TrackingEngine />
      <FillNotifier />
    </div>
  );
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
        body: `Filled at ${formatPrice(fill.price)} USDT`,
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
}: {
  label: string;
  width: number;
  limits: readonly [number, number];
  defaultWidth: number;
  onWidth: (width: number) => void;
  children: ReactNode;
}) {
  return (
    <aside className="panel-lg relative flex shrink-0 flex-col border-l border-ex-border bg-ex-panel" style={{ width }}>
      <Splitter
        axis="x"
        grow="left"
        label={label}
        value={width}
        min={limits[0]}
        max={limits[1]}
        defaultValue={defaultWidth}
        onChange={onWidth}
        className="left-0"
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
