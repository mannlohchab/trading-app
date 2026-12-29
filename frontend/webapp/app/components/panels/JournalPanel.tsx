// Trade journal dock panel: every closed paper trade, how it ended, and a note box.
// Trades come from the account; the notes live in this browser (lib/journal).
import { useMemo, useState } from "react";
import { pairTicker } from "../../lib/api/market";
import { formatAgo, formatDateTime } from "../../lib/format";
import { setJournalNote, useJournalNotes } from "../../lib/journal";
import { journalTrades, noteOf, type JournalTrade } from "../../lib/trade-journal";
import { useTradingStore } from "../../lib/trading-store";
import { TradeSummary } from "../trades/TradeSummary";
import { EmptyState } from "../ui/Skeleton";
import { PanelHeader } from "./PanelHeader";

export function JournalPanel({ onClose }: { onClose: () => void }) {
  const { orders, positions, symbol, accountStatus } = useTradingStore();
  const notes = useJournalNotes();
  const [thisPair, setThisPair] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const trades = useMemo(() => journalTrades(orders, positions), [orders, positions]);
  const shown = thisPair ? trades.filter((t) => t.symbol === symbol) : trades;
  const noted = shown.filter((t) => noteOf(t, notes)).length;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader
        title="Trade journal"
        onClose={onClose}
        actions={
          <label className="flex cursor-pointer items-center gap-1.5 text-label text-ex-muted">
            <input
              type="checkbox"
              checked={thisPair}
              onChange={(e) => setThisPair(e.target.checked)}
              className="size-3 accent-ex-accent"
            />
            This pair
          </label>
        }
      />
      {shown.length > 0 && (
        <div className="flex shrink-0 justify-between border-b border-ex-border px-3 py-2 font-mono text-micro">
          <span className="text-ex-muted">
            {shown.length} closed trade{shown.length === 1 ? "" : "s"}
          </span>
          <span className="text-ex-muted">{noted} noted</span>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {shown.length === 0 ? (
          <EmptyState
            title={accountStatus === "loading" ? "Loading your trades…" : "Nothing to journal yet"}
            description="When a paper trade closes it lands here with how it ended, ready for a note."
          />
        ) : (
          <ul>
            {shown.map((trade) => (
              <JournalRow
                key={trade.id}
                trade={trade}
                note={noteOf(trade, notes)}
                open={openId === trade.id}
                onToggle={() => setOpenId((id) => (id === trade.id ? null : trade.id))}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function JournalRow({ trade, note, open, onToggle }: { trade: JournalTrade; note: string; open: boolean; onToggle: () => void }) {
  const closed = trade.exits.at(-1)!.time;
  return (
    <li className="border-b border-ex-border/60">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-ex-panel-2"
      >
        <TradeSummary trade={trade} className="min-w-0 flex-1" />
        {note && !open && (
          <span role="img" aria-label="Has a note" title="Has a note" className="shrink-0 text-micro">
            📝
          </span>
        )}
        <span className="shrink-0 font-mono text-micro text-ex-muted" title={formatDateTime(closed)}>
          {formatAgo(closed)}
        </span>
      </button>
      {open && (
        <div className="px-3 pb-3">
          <textarea
            value={note}
            onChange={(e) => setJournalNote(trade.noteKeys, e.target.value)}
            placeholder="Why this trade? Setup, plan, what you'd repeat or avoid…"
            rows={3}
            aria-label={`Note for ${trade.side} ${pairTicker(trade.symbol)}`}
            className="w-full resize-y rounded border border-ex-border-strong bg-ex-panel p-2 text-label text-ex-text placeholder:text-ex-muted focus:border-ex-accent focus:outline-none"
          />
        </div>
      )}
    </li>
  );
}
