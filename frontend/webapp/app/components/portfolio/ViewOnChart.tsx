// "View on chart" on the Portfolio page's rows: opens the pair's chart with that trade's levels on it.
import { useNavigate } from "react-router";
import { registerExchange } from "../../lib/api/market";
import { changeTerminalLayout } from "../../lib/layout";
import { focusTrade, type ChartTrade } from "../../lib/trade-focus";
import { useTradingStore } from "../../lib/trading-store";
import { Icon } from "../ui/Icon";

export function useViewOnChart() {
  const { accountId, setSymbol } = useTradingStore();
  const navigate = useNavigate();
  return (trade: ChartTrade) => {
    if (!accountId) return;
    if (trade.exchange) registerExchange(trade.symbol, trade.exchange);
    setSymbol(trade.symbol);
    focusTrade(accountId, trade);
    // Looking at a trade: an order ticket left open earlier stays out of the way.
    changeTerminalLayout((l) => ({ ...l, orderOpen: false }));
    navigate("/chart");
  };
}

export function ViewOnChartButton({ trade }: { trade: ChartTrade }) {
  const view = useViewOnChart();
  return (
    <button
      type="button"
      aria-label={`View ${trade.symbol} ${trade.name} on chart`}
      onClick={(e) => {
        e.stopPropagation();
        view(trade);
      }}
      className="press mr-2 inline-flex align-middle items-center gap-1.5 rounded-full border border-fg/[0.1] px-3 py-1 text-label text-ex-text hover:bg-fg/[0.06]"
    >
      <Icon size={13}>
        <path d="M3 3v18h18" />
        <path d="M7 15l4-5 3 3 5-7" />
      </Icon>
      View on chart
    </button>
  );
}
