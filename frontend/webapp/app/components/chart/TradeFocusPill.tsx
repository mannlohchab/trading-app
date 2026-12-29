// Over the chart: the trade opened with "View on chart", with its levels, a switch to the pair's other
// open trades, and buttons to hide its lines or go back to showing every trade.
import { useEffect, useMemo, useRef, useState } from "react";
import { exchangeOf } from "../../lib/api/market";
import { formatPaperPrice, formatPaperSize } from "../../lib/paper-sizing";
import { clearTradeFocus, continueTradeFocus, focusTrade, openTradesOn, resolveTrade, setTradeFocusHidden, useTradeFocus, type ChartTrade } from "../../lib/trade-focus";
import { useTradingStore } from "../../lib/trading-store";
import { useDismiss } from "../ui/dismiss";
import { Caret, CloseIcon, EyeIcon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuTitle } from "../ui/Menu";
import { useToast } from "../ui/Toast";

export const TRADE_PILL_LABEL = "Trade on the chart";

/** Longer than one account refresh: an order can show as filled just before its position does. */
const GONE_AFTER_MS = 4000;

/** The focused trade as it is now. Lets go of it once it has closed or the account has changed. */
export function useFocusedTrade() {
  const focus = useTradeFocus();
  const { accountId, account, positions, orders } = useTradingStore();
  const { toast } = useToast();
  const trade = useMemo(() => resolveTrade(focus, { accountId, positions, orders }), [focus, accountId, positions, orders]);

  const otherAccount = !!focus && accountId !== null && focus.accountId !== accountId;
  useEffect(() => {
    if (otherAccount) clearTradeFocus();
  }, [otherAccount]);

  const gone = !!focus && !otherAccount && !!account && !trade;
  useEffect(() => {
    if (!gone) return;
    const timer = window.setTimeout(() => {
      clearTradeFocus();
      toast({ tone: "info", title: "That trade is no longer open", description: "Its levels were removed from the chart." });
    }, GONE_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [gone, toast]);

  // A filled order carries on as its position.
  const moved = !!focus && !!trade && trade.id !== focus.id;
  useEffect(() => {
    if (moved && trade) continueTradeFocus(trade);
  }, [moved, trade]);

  return { trade, hidden: !!focus?.hidden, view: focus?.view ?? 0 };
}

const priceOf = (t: ChartTrade, value: number) => formatPaperPrice(value, t.symbol, t.exchange);
const summary = (t: ChartTrade) => `${t.name} ${formatPaperSize(t.size, t.symbol, t.exchange)} @ ${t.entry == null ? "market" : priceOf(t, t.entry)}`;

export function TradeFocusPill({ trade, hidden }: { trade: ChartTrade | null; hidden: boolean }) {
  const { symbol, accountId, positions, orders } = useTradingStore();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), [ref]);

  if (!trade || !accountId || trade.symbol !== symbol || (trade.exchange && trade.exchange !== exchangeOf(symbol))) return null;
  const others = openTradesOn(trade, positions, orders);
  const canSwitch = others.some((t) => t.key !== trade.key);

  return (
    <div
      ref={ref}
      role="group"
      aria-label={TRADE_PILL_LABEL}
      className="pointer-events-auto absolute bottom-[8.25rem] left-3 z-(--z-raised) flex max-w-[calc(100%-6rem)] flex-wrap items-center gap-x-3 gap-y-1 rounded-[12px] border border-ex-border bg-ex-panel py-1 pl-3 pr-1 text-label text-ex-text shadow-lg"
    >
      <button
        type="button"
        disabled={!canSwitch}
        aria-haspopup="menu"
        aria-expanded={open}
        title={canSwitch ? `Switch between your open trades on ${trade.symbol}` : undefined}
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5 font-medium enabled:hover:text-ex-accent-soft"
      >
        <span aria-hidden className={`size-2 rounded-full ${trade.side === "buy" ? "bg-ex-up" : "bg-ex-down"}`} />
        {summary(trade)}
        {canSwitch && <Caret />}
      </button>
      <span className="text-ex-muted">{trade.status}</span>
      <Level name="SL" missing="No stop loss" value={trade.stopLoss} trade={trade} tone="text-ex-down" />
      <Level name="TP" missing="No take profit" value={trade.takeProfit} trade={trade} tone="text-ex-up" />
      {trade.exit && <Level name="Exit" missing="" value={trade.exit.price} trade={trade} tone="text-ex-text" />}
      <span className="flex items-center">
        <IconButton label={hidden ? "Show this trade's lines" : "Hide this trade's lines"} active={hidden} onClick={() => setTradeFocusHidden(!hidden)}>
          <EyeIcon off={hidden} />
        </IconButton>
        <IconButton label="Clear, and show all trades" onClick={clearTradeFocus}>
          <CloseIcon />
        </IconButton>
      </span>
      {open && canSwitch && (
        <Menu label={`Open trades on ${trade.symbol}`} align="top-start" className="w-80 max-w-[80vw]">
          <MenuTitle>Open trades on {trade.symbol}</MenuTitle>
          {others.map((t) => (
            <MenuItem
              key={t.key}
              label={summary(t)}
              hint={t.status}
              checked={t.key === trade.key}
              onSelect={() => {
                setOpen(false);
                focusTrade(accountId, t);
              }}
            />
          ))}
          <MenuItem
            label="Show all trades"
            checked={false}
            onSelect={() => {
              setOpen(false);
              clearTradeFocus();
            }}
          />
        </Menu>
      )}
    </div>
  );
}

function Level({ name, missing, value, trade, tone }: { name: string; missing: string; value: number | null; trade: ChartTrade; tone: string }) {
  if (value == null) return <span className="rounded border border-dashed border-ex-border-strong px-1.5 text-ex-muted">{missing}</span>;
  return (
    <span>
      <span className={`font-medium ${tone}`}>{name}</span> <span className="font-mono">{priceOf(trade, value)}</span>
    </span>
  );
}
