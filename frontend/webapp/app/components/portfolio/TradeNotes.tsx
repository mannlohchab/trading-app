// The Portfolio page's Journal tab: every fill with the user's own note. Says what the tab is for,
// shows which trades still need a note, and saves while typing (lib/journal, this browser only).
import { useState } from "react";
import { Link } from "react-router";
import { formatDateTime } from "../../lib/format";
import { setJournalNote, useJournalNotes } from "../../lib/journal";
import { formatPaperPrice, formatPaperSize } from "../../lib/paper-sizing";
import type { Fill } from "../../lib/types";
import { EmptyNote } from "../shell/Page";
import { Button } from "../ui/Button";

const MAX_LENGTH = 1000;
const SHOWN = 100;
const TEMPLATE = "Why I took it: \nMy plan (stop, target): \nWhat happened: \nLesson: ";

const FULL_JOURNAL_LINK = (
  <Link to="/journals" className="font-medium text-ex-accent-soft hover:underline">
    Open the full Journal
  </Link>
);

export function TradeNotes({ fills }: { fills: Fill[] }) {
  const notes = useJournalNotes();
  const [editing, setEditing] = useState<string | null>(null);

  if (!fills.length) {
    return <EmptyNote>No trades yet. Place a paper trade and it appears here, ready for a note on why you took it and what you learned.</EmptyNote>;
  }

  const shown = fills.slice(0, SHOWN);
  const written = shown.filter((f) => notes[f.id]).length;

  const finish = (id: string) => {
    // An untouched template is not a note.
    if (notes[id]?.trim() === TEMPLATE.trim()) setJournalNote(id, "");
    setEditing(null);
  };

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 border-b border-fg/[0.05] px-5 py-3.5">
        <div className="max-w-[640px]">
          <p className="text-body text-ex-text">Write a short note on each trade: why you took it, and what you learned.</p>
          <p className="mt-0.5 text-label text-ex-muted">
            Trades appear here by themselves. Notes are saved in this browser only. For screenshots, tags and your own columns: {FULL_JOURNAL_LINK}.
          </p>
        </div>
        <span className="text-label text-ex-muted">
          {written} of {shown.length} {shown.length === 1 ? "trade" : "trades"} noted
        </span>
      </div>
      <ul className="divide-y divide-fg/[0.05]">
        {shown.map((f) => (
          <li key={f.id} className="grid grid-cols-[220px_minmax(0,1fr)] gap-4 px-5 py-3.5 max-md:grid-cols-1 max-md:gap-2">
            <div>
              <div className="text-body font-semibold text-ex-text">
                <span className={f.side === "buy" ? "text-ex-up" : "text-ex-down"}>{f.side === "buy" ? "Bought" : "Sold"}</span> {formatPaperSize(f.size, f.symbol, f.exchange)} {f.symbol}
              </div>
              <div className="font-mono text-label text-ex-muted">
                at {formatPaperPrice(f.price, f.symbol, f.exchange)} · {formatDateTime(f.time)}
              </div>
            </div>
            <TradeNote
              fill={f}
              note={notes[f.id] ?? ""}
              editing={editing === f.id}
              onEdit={() => {
                if (editing) finish(editing);
                setEditing(f.id);
              }}
              onDone={() => finish(f.id)}
            />
          </li>
        ))}
      </ul>
    </>
  );
}

function TradeNote({ fill, note, editing, onEdit, onDone }: { fill: Fill; note: string; editing: boolean; onEdit: () => void; onDone: () => void }) {
  const trade = `${fill.symbol} ${fill.side}, ${formatDateTime(fill.time)}`;

  if (!editing) {
    return note ? (
      <div className="flex items-start justify-between gap-4">
        <p className="min-w-0 whitespace-pre-wrap break-words text-body text-ex-text">{note}</p>
        <Button size="sm" onClick={onEdit} aria-label={`Edit note for ${trade}`}>
          Edit
        </Button>
      </div>
    ) : (
      <div className="flex items-center justify-between gap-4">
        <span className="text-body text-ex-muted">No note yet</span>
        <Button size="sm" onClick={onEdit} aria-label={`Add note for ${trade}`}>
          Add note
        </Button>
      </div>
    );
  }

  return (
    <div>
      <textarea
        autoFocus
        value={note}
        onChange={(e) => setJournalNote(fill.id, e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onDone();
        }}
        rows={4}
        maxLength={MAX_LENGTH}
        placeholder="Example: Bought the retest of support. Stop below the low. Entered too early; next time wait for the candle to close."
        aria-label={`Note for ${trade}`}
        className="w-full resize-y rounded-xl border border-fg/[0.07] bg-ex-well px-3 py-2 text-body text-ex-text outline-none transition-colors placeholder:text-ex-muted focus:border-ex-accent-soft"
      />
      <div className="mt-2 flex items-center gap-2">
        {!note && (
          <Button size="sm" variant="ghost" onClick={() => setJournalNote(fill.id, TEMPLATE)}>
            Use a template
          </Button>
        )}
        <span className="ml-auto text-label text-ex-muted">Saves as you type</span>
        <Button size="sm" variant="primary" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}
