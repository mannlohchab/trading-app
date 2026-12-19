// Trade journal dock panel: every paper fill as a journal entry with a note box, plus totals.
// Fills come from the account; the notes live in this browser (lib/journal).
import { useMemo, useState } from "react";
import { pairTicker } from "../../lib/api/market";
import { formatAgo, formatCompact, formatDateTime, formatPrice, formatQty } from "../../lib/format";
import { setJournalNote, useJournalNotes } from "../../lib/journal";
import { useTradingStore } from "../../lib/trading-store";
import type { Fill } from "../../lib/types";
import { EmptyState } from "../ui/Skeleton";
import { PanelHeader } from "./PanelHeader";

export function JournalPanel({ onClose }: { onClose: () => void }) {
  const { fills, symbol, accountStatus } = useTradingStore();
  const notes = useJournalNotes();
  const [thisPair, setThisPair] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const shown = useMemo(() => {
    const list = thisPair ? fills.filter((f) => f.symbol === symbol) : fills;
    return [...list].sort((a, b) => b.time - a.time);
  }, [fills, thisPair, symbol]);

  const stats = useMemo(() => {
    let bought = 0;
    let sold = 0;
    for (const f of shown) (f.side === "buy" ? (bought += f.size * f.price) : (sold += f.size * f.price));
    return { bought, sold };
  }, [shown]);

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
            {shown.length} fill{shown.length === 1 ? "" : "s"}
          </span>
          <span className="text-ex-up">B ${formatCompact(stats.bought)}</span>
          <span className="text-ex-down">S ${formatCompact(stats.sold)}</span>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {shown.length === 0 ? (
          <EmptyState
            title={accountStatus === "loading" ? "Loading your fills…" : "Nothing to journal yet"}
            description="Each paper trade you make lands here, ready for a note on why you took it."
          />
        ) : (
          <ul>
            {shown.map((fill) => (
              <JournalRow
                key={fill.id}
                fill={fill}
                note={notes[fill.id] ?? ""}
                open={openId === fill.id}
                onToggle={() => setOpenId((id) => (id === fill.id ? null : fill.id))}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function JournalRow({ fill, note, open, onToggle }: { fill: Fill; note: string; open: boolean; onToggle: () => void }) {
  const buy = fill.side === "buy";
  return (
    <li className="border-b border-ex-border/60">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-ex-panel-2"
      >
        <span
          className={`shrink-0 rounded px-1 py-px text-micro font-semibold ${
            buy ? "bg-ex-up/15 text-ex-up" : "bg-ex-down/15 text-ex-down"
          }`}
        >
          {buy ? "BUY" : "SELL"}
        </span>
        <span className="min-w-0 flex-1 truncate text-label text-ex-text">
          {pairTicker(fill.symbol)}
          <span className="ml-1.5 font-mono text-ex-muted">
            {formatQty(fill.size)} @ {formatPrice(fill.price)}
          </span>
        </span>
        {note && !open && (
          <span aria-label="Has a note" title="Has a note" className="shrink-0 text-micro">
            📝
          </span>
        )}
        <span className="shrink-0 font-mono text-micro text-ex-muted" title={formatDateTime(fill.time)}>
          {formatAgo(fill.time)}
        </span>
      </button>
      {open && (
        <div className="px-3 pb-3">
          <textarea
            value={note}
            onChange={(e) => setJournalNote(fill.id, e.target.value)}
            placeholder="Why this trade? Setup, plan, what you'd repeat or avoid…"
            rows={3}
            aria-label={`Note for ${fill.side} ${pairTicker(fill.symbol)}`}
            className="w-full resize-y rounded border border-ex-border-strong bg-ex-panel p-2 text-label text-ex-text placeholder:text-ex-muted focus:border-ex-accent focus:outline-none"
          />
        </div>
      )}
    </li>
  );
}
