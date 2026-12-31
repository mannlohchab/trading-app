// The ▾ after a journal's title: the user's journals to jump to, the page with all of them, and a
// new one.
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { listJournals, type Journal, type JournalSummary } from "../../lib/api/journal";
import { rowCount } from "../../lib/journal-table";
import { I } from "./icons";
import { NewJournalDialog } from "./NewJournalDialog";
import { Popover, PopItem, PopSeparator } from "./Popover";

export function JournalSwitcher({ journal }: { journal: Journal }) {
  const navigate = useNavigate();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [list, setList] = useState<JournalSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [creating, setCreating] = useState(false);
  const open = !!anchor;

  const load = useCallback(() => {
    setFailed(false);
    listJournals().then(setList, () => setFailed(true));
  }, []);
  // Asked for on every opening, over the list from last time: rows and names change meanwhile.
  useEffect(() => {
    if (open) load();
  }, [open, load]);

  const pick = (action: () => void) => () => {
    setAnchor(null);
    action();
  };

  return (
    <>
      <button
        type="button"
        aria-label="Switch journal"
        title="Switch journal"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={(e) => {
          const el = e.currentTarget;
          setAnchor((a) => (a ? null : el));
        }}
        className={`mt-2 flex size-8 shrink-0 items-center justify-center rounded-md text-ex-muted transition-colors hover:bg-fg/[0.06] hover:text-ex-text max-md:mt-0.5 mono:mt-0.5 mono:size-7 [&>svg]:size-5 mono:[&>svg]:size-4 ${open ? "bg-fg/[0.06] text-ex-text" : ""}`}
      >
        {I.chevron}
      </button>

      {anchor && (
        <Popover anchor={anchor} onClose={() => setAnchor(null)} width={280} className="p-1" label="Switch journal">
          <div className="max-h-[320px] overflow-y-auto">
            {list?.map((j) => {
              const current = j.id === journal.id;
              // The open journal's name and icon may have changed since the list was read.
              const { title, icon } = current ? journal : j;
              return (
                <PopItem
                  key={j.id}
                  icon={icon ?? I.book}
                  label={title}
                  hint={j.isMain ? `Main · ${rowCount(j.entryCount)}` : rowCount(j.entryCount)}
                  active={current}
                  onClick={pick(() => {
                    if (!current) navigate(`/journals/${j.id}`);
                  })}
                />
              );
            })}
            {!list && !failed && <p className="px-2 py-1.5 text-body text-ex-muted">Loading your journals…</p>}
            {failed && <PopItem label="Couldn't load your journals" hint="Try again" onClick={load} />}
          </div>
          <PopSeparator />
          <PopItem icon={I.grid} label="All journals" onClick={pick(() => navigate("/journals/all"))} />
          <PopItem icon={I.plus} label="New journal…" onClick={pick(() => setCreating(true))} />
        </Popover>
      )}
      {creating && <NewJournalDialog onClose={() => setCreating(false)} />}
    </>
  );
}
