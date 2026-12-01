import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Navigate } from "react-router";
import type { Route } from "./+types/home";
import { AiPanel } from "../components/ai/AiPanel";
import { AuthLoading } from "../components/AuthShell";
import { BottomPanel } from "../components/BottomPanel";
import { OrderForm } from "../components/OrderForm";
import { RightDock } from "../components/RightDock";
import { ShortcutsDialog } from "../components/ShortcutsDialog";
import { ToolbarSession } from "../components/TopNav";
import { TradingChart } from "../components/chart/TradingChart";
import { Splitter } from "../components/ui/Splitter";
import { ToastProvider, useToast } from "../components/ui/Toast";
import { authRedirect, useAuth } from "../lib/auth";
import { BOTH_PANELS_MIN_WIDTH, DEFAULT_LAYOUT, LIMITS, toggleSidePanel, useTerminalLayout, type SidePanel } from "../lib/layout";
import { useShortcuts, type Shortcut } from "../lib/shortcuts";
import { TradingStoreProvider, useQuote, useTradingStore } from "../lib/trading-store";
import type { Side } from "../lib/types";

export function meta({}: Route.MetaArgs) {
  return [
    { title: "ZRS Exchange — Paper trading terminal" },
    { name: "description", content: "Paper trading terminal with live Binance prices" },
  ];
}

export default function Home() {
  const { user, ready } = useAuth();
  if (!ready) return <AuthLoading />;
  const redirect = authRedirect(user);
  if (redirect) return <Navigate to={redirect} replace />;

  return (
    <ToastProvider>
      <TradingStoreProvider>
        <Terminal />
      </TradingStoreProvider>
    </ToastProvider>
  );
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
  /** Side panels slide over the chart instead of squeezing it. */
  const narrow = !useMediaQuery("(min-width: 1024px)");
  const blotterMax = Math.max(LIMITS.blotterHeight[0], Math.min(LIMITS.blotterHeight[1], Math.round(useWindowHeight() * 0.6)));

  const setPanel = (panel: SidePanel, open: boolean) => setLayout((l) => toggleSidePanel(l, panel, open, wide));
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
      {
        id: "panel.blotter",
        keys: "Shift+P",
        description: "Paper trading blotter",
        group: "Panels",
        run: () => setLayout((l) => ({ ...l, blotterOpen: !l.blotterOpen })),
      },
    ],
    // setPanel/openTicket only close over `wide` and stable setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layout.orderOpen, layout.aiOpen, wide],
  );
  useShortcuts(panelShortcuts);

  const side = (
    <>
      {layout.aiOpen && (
        <SidePanelFrame
          label="Resize AI assistant"
          narrow={narrow}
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
          narrow={narrow}
          width={layout.orderWidth}
          limits={LIMITS.orderWidth}
          defaultWidth={DEFAULT_LAYOUT.orderWidth}
          onWidth={(orderWidth) => setLayout({ orderWidth })}
        >
          <OrderForm onClose={() => setPanel("order", false)} />
        </SidePanelFrame>
      )}
      <RightDock
        orderOpen={layout.orderOpen}
        onToggleOrder={() => setPanel("order", !layout.orderOpen)}
        aiOpen={layout.aiOpen}
        onToggleAi={() => setPanel("ai", !layout.aiOpen)}
        blotterOpen={layout.blotterOpen}
        onToggleBlotter={() => setLayout((l) => ({ ...l, blotterOpen: !l.blotterOpen }))}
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
    <div className="flex h-dvh min-h-0 flex-col overflow-hidden bg-ex-bg">
      <TradingChart
        toolbarEnd={
          <ToolbarSession
            orderOpen={layout.orderOpen}
            onToggleOrder={() => setPanel("order", !layout.orderOpen)}
            onShowShortcuts={() => setShortcutsOpen(true)}
          />
        }
        onTrade={() => setPanel("order", true)}
        side={side}
        below={below}
      />
      <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      <ConnectionWatcher />
    </div>
  );
}

/**
 * A side panel with a drag handle on its left edge. On narrow screens it slides over the chart
 * (next to the dock) instead of taking width from it.
 */
function SidePanelFrame({
  label,
  narrow,
  width,
  limits,
  defaultWidth,
  onWidth,
  children,
}: {
  label: string;
  narrow: boolean;
  width: number;
  limits: readonly [number, number];
  defaultWidth: number;
  onWidth: (width: number) => void;
  children: ReactNode;
}) {
  return (
    <aside
      className={`flex flex-col border-l border-ex-border bg-ex-panel ${
        narrow ? "absolute inset-y-0 right-11 z-(--z-drawer) max-w-[calc(100%-5.5rem)] shadow-2xl shadow-black" : "relative shrink-0"
      }`}
      style={{ width }}
    >
      {!narrow && (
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
      )}
      {children}
    </aside>
  );
}

/** Tells the user when live prices stop (after a grace period) and when they come back. */
function ConnectionWatcher() {
  const { live } = useQuote();
  const { toast } = useToast();
  const wasLive = useRef(false);
  const warned = useRef(false);

  useEffect(() => {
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
  }, [live, toast]);

  return null;
}
