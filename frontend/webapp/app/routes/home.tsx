import { useState } from "react";
import { Navigate } from "react-router";
import type { Route } from "./+types/home";
import { AiPanel } from "../components/ai/AiPanel";
import { AuthLoading } from "../components/AuthShell";
import { BottomPanel } from "../components/BottomPanel";
import { OrderForm } from "../components/OrderForm";
import { RightDock } from "../components/RightDock";
import { ToolbarSession } from "../components/TopNav";
import { TradingChart } from "../components/chart/TradingChart";
import { authRedirect, useAuth } from "../lib/auth";
import { TradingStoreProvider } from "../lib/trading-store";

const AI_OPEN_KEY = "terminal.aiOpen";
const BLOTTER_OPEN_KEY = "terminal.blotterOpen";

export function meta({}: Route.MetaArgs) {
  return [
    { title: "ZRS Exchange — Paper trading terminal" },
    { name: "description", content: "Paper trading terminal with live Binance prices" },
  ];
}

export default function Home() {
  const { user, ready } = useAuth();
  const [orderOpen, setOrderOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(() => typeof window !== "undefined" && window.localStorage.getItem(AI_OPEN_KEY) === "1");
  const [blotterOpen, setBlotterOpen] = useState(
    () => typeof window !== "undefined" && window.localStorage.getItem(BLOTTER_OPEN_KEY) === "1",
  );
  const toggleAi = (open: boolean) => {
    setAiOpen(open);
    window.localStorage.setItem(AI_OPEN_KEY, open ? "1" : "0");
  };
  const toggleBlotter = (open: boolean) => {
    setBlotterOpen(open);
    window.localStorage.setItem(BLOTTER_OPEN_KEY, open ? "1" : "0");
  };

  if (!ready) return <AuthLoading />;
  const redirect = authRedirect(user);
  if (redirect) return <Navigate to={redirect} replace />;

  return (
    <TradingStoreProvider>
      <div className="flex h-dvh min-h-0 flex-col overflow-hidden bg-ex-bg">
        <TradingChart
          toolbarEnd={<ToolbarSession orderOpen={orderOpen} onToggleOrder={() => setOrderOpen((open) => !open)} />}
          onTrade={() => setOrderOpen(true)}
          side={
            <>
              {aiOpen && <AiPanel onClose={() => toggleAi(false)} />}
              {orderOpen && (
                <aside className="flex w-[320px] shrink-0 flex-col border-l border-ex-border bg-ex-panel">
                  <OrderForm onClose={() => setOrderOpen(false)} />
                </aside>
              )}
              <RightDock
                orderOpen={orderOpen}
                onToggleOrder={() => setOrderOpen((open) => !open)}
                aiOpen={aiOpen}
                onToggleAi={() => toggleAi(!aiOpen)}
                blotterOpen={blotterOpen}
                onToggleBlotter={() => toggleBlotter(!blotterOpen)}
              />
            </>
          }
          below={<BottomPanel open={blotterOpen} onToggle={() => toggleBlotter(!blotterOpen)} />}
        />
      </div>
    </TradingStoreProvider>
  );
}
