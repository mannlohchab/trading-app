// The ⋯ menu of a journal: making it the main one, the rows deleted lately, and deleting it. The
// user's other journals are in the switcher beside the title (JournalSwitcher).
import { useEffect, useState } from "react";
import { humanizeApiError } from "../../lib/api/client";
import { listDeletedEntries, type Entry, type Journal } from "../../lib/api/journal";
import { cellText, rowCount } from "../../lib/journal-table";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";
import { I } from "./icons";
import { Popover, PopItem, PopSeparator } from "./Popover";

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });

export function JournalMenu({
  anchor,
  onClose,
  journal,
  entries,
  onMakeMain,
  onRestore,
  onDelete,
}: {
  /** The button it hangs from; null while closed. */
  anchor: HTMLElement | null;
  onClose: () => void;
  journal: Journal;
  entries: Entry[];
  onMakeMain: () => Promise<void>;
  onRestore: (entryId: string) => Promise<boolean>;
  onDelete: () => void;
}) {
  const [showDeleted, setShowDeleted] = useState(false);

  const pick = (action: () => void) => () => {
    onClose();
    action();
  };

  return (
    <>
      {anchor && (
        <Popover anchor={anchor} onClose={onClose} width={250} align="end" className="p-1" label="Journal menu">
          <div className="px-2 pb-1 pt-1 text-micro text-ex-muted">
            {journal.isMain ? "Main journal · " : ""}
            {rowCount(entries.length)} · edited {day(journal.updatedAt)}
          </div>
          <PopSeparator />
          {!journal.isMain && <PopItem icon={I.book} label="Make this my main journal" onClick={pick(() => void onMakeMain())} />}
          <PopItem icon={I.duplicate} label="Deleted rows…" onClick={pick(() => setShowDeleted(true))} />
          <PopSeparator />
          <PopItem icon={I.trash} label="Delete journal" danger onClick={onDelete} />
        </Popover>
      )}
      {showDeleted && <DeletedRowsDialog journal={journal} onRestore={onRestore} onClose={() => setShowDeleted(false)} />}
    </>
  );
}

function DeletedRowsDialog({ journal, onRestore, onClose }: { journal: Journal; onRestore: (entryId: string) => Promise<boolean>; onClose: () => void }) {
  const [list, setList] = useState<(Entry & { deletedAt: string })[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    listDeletedEntries(journal.id).then(setList, (err) => setError(humanizeApiError(err)));
  }, [journal.id]);

  /** The row's first filled cells, enough to recognise it. */
  const summary = (entry: Entry) =>
    journal.columns
      .map((c) => {
        const v = entry.values[c.id];
        if (c.type === "images") return Array.isArray(v) && v.length ? `${v.length} ${v.length === 1 ? "picture" : "pictures"}` : "";
        return cellText(c, v);
      })
      .filter(Boolean)
      .slice(0, 5)
      .join(" · ") || "Empty row";

  const restore = async (id: string) => {
    setBusy(id);
    if (await onRestore(id)) setList((l) => l && l.filter((e) => e.id !== id));
    setBusy(null);
  };

  return (
    <Modal open onClose={onClose} label="Deleted rows" position="center" className="max-w-lg">
      <div className="p-5">
        <h2 className="text-control font-semibold text-ex-text">Deleted rows</h2>
        <p className="mt-0.5 text-label text-ex-muted">A deleted row is kept here for 30 days, with its pictures.</p>
        <div className="mt-4 max-h-[50vh] overflow-y-auto">
          {error && <p role="alert" className="py-3 text-body text-ex-down">{error}</p>}
          {!error && !list && <p className="py-3 text-body text-ex-muted">Loading…</p>}
          {list && !list.length && <p className="py-3 text-body text-ex-muted">No deleted rows.</p>}
          {list?.map((e) => (
            <div key={e.id} className="flex items-center gap-3 border-t border-ex-border py-2.5">
              <div className="min-w-0 flex-1">
                <div className="truncate text-body text-ex-text">{summary(e)}</div>
                <div className="text-label text-ex-muted">Deleted {day(e.deletedAt)}</div>
              </div>
              <Button size="sm" disabled={busy !== null} onClick={() => void restore(e.id)}>
                {busy === e.id ? "Restoring…" : "Restore"}
              </Button>
            </div>
          ))}
        </div>
        <div className="mt-4 flex justify-end">
          <Button data-autofocus onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    </Modal>
  );
}
