// State of one open journal: the page, its columns and view, and its rows. Every change shows at
// once and is saved in the background; if a save fails the journal is reloaded from the server so
// the screen never shows something that isn't stored.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  createEntry,
  deleteEntry,
  duplicateEntry,
  getJournal,
  makeMainJournal,
  restoreEntry,
  updateEntry,
  updateJournal,
  uploadImage,
  type CellValue,
  type Column,
  type Entry,
  type Journal,
  type Values,
  type View,
} from "../../lib/api/journal";
import { humanizeApiError } from "../../lib/api/client";
import { columnsChangeValues } from "../../lib/journal-table";
import { useToast } from "../ui/Toast";

type State = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; journal: Journal; entries: Entry[] };

export type PageFields = Partial<Pick<Journal, "title" | "icon" | "description" | "cover">>;

export function useJournal(id: string) {
  const [state, setState] = useState<State>({ status: "loading" });
  const latest = useRef(state);
  latest.current = state;
  const { toast: push } = useToast();
  const viewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const { journal, entries } = await getJournal(id, signal);
        setState({ status: "ready", journal, entries });
      } catch (err) {
        if (signal?.aborted) return;
        setState({ status: "error", message: humanizeApiError(err) });
      }
    },
    [id],
  );

  useEffect(() => {
    const ctrl = new AbortController();
    setState({ status: "loading" });
    void load(ctrl.signal);
    return () => ctrl.abort();
  }, [load]);

  const failed = useCallback(
    (err: unknown, title = "Couldn't save that change") => {
      push({ tone: "error", title, description: humanizeApiError(err), id: "journal-save" });
      void load();
    },
    [push, load],
  );

  const patchLocal = useCallback((fn: (journal: Journal, entries: Entry[]) => { journal?: Journal; entries?: Entry[] }) => {
    setState((s) => {
      if (s.status !== "ready") return s;
      const next = fn(s.journal, s.entries);
      return { status: "ready", journal: next.journal ?? s.journal, entries: next.entries ?? s.entries };
    });
  }, []);

  const setPage = useCallback(
    (fields: PageFields) => {
      patchLocal((j) => ({ journal: { ...j, ...fields } }));
      updateJournal(id, fields).catch((err) => failed(err));
    },
    [id, patchLocal, failed],
  );

  const setColumns = useCallback(
    async (columns: Column[]) => {
      const s = latest.current;
      const converts = s.status === "ready" && columnsChangeValues(s.journal.columns, columns);
      patchLocal((j) => ({ journal: { ...j, columns } }));
      try {
        const r = await updateJournal(id, { columns });
        // Rows come back converted only when cells changed; otherwise keep edits made meanwhile.
        patchLocal(() => ({ journal: r.journal, ...(converts && r.entries && { entries: r.entries }) }));
      } catch (err) {
        failed(err);
      }
    },
    [id, patchLocal, failed],
  );

  /** Sorts and filters are saved a moment after the last change (typing a filter value). */
  const setView = useCallback(
    (view: View) => {
      patchLocal((j) => ({ journal: { ...j, view } }));
      if (viewTimer.current) clearTimeout(viewTimer.current);
      viewTimer.current = setTimeout(() => {
        updateJournal(id, { view }).catch((err) => failed(err));
      }, 500);
    },
    [id, patchLocal, failed],
  );

  const setCell = useCallback(
    (entryId: string, columnId: string, value: CellValue) => {
      patchLocal((_, entries) => ({
        entries: entries.map((e) => {
          if (e.id !== entryId) return e;
          const values = { ...e.values };
          if (value === null || value === "" || (Array.isArray(value) && !value.length)) delete values[columnId];
          else values[columnId] = value;
          return { ...e, values };
        }),
      }));
      return updateEntry(id, entryId, { values: { [columnId]: value === "" ? null : value } }).catch((err) => failed(err));
    },
    [id, patchLocal, failed],
  );

  const addRow = useCallback(
    async (position?: number, values?: Values) => {
      try {
        const entry = await createEntry(id, { position, values });
        patchLocal((_, entries) => ({ entries: [...entries, entry].sort((a, b) => a.position - b.position) }));
        return entry;
      } catch (err) {
        failed(err, "Couldn't add a row");
        return null;
      }
    },
    [id, patchLocal, failed],
  );

  const duplicateRow = useCallback(
    async (entryId: string) => {
      try {
        const entry = await duplicateEntry(id, entryId);
        patchLocal((_, entries) => ({ entries: [...entries, entry].sort((a, b) => a.position - b.position) }));
        return entry;
      } catch (err) {
        failed(err, "Couldn't duplicate the row");
        return null;
      }
    },
    [id, patchLocal, failed],
  );

  const restoreRow = useCallback(
    async (entryId: string) => {
      try {
        const entry = await restoreEntry(id, entryId);
        patchLocal((_, entries) => ({ entries: [...entries.filter((e) => e.id !== entryId), entry].sort((a, b) => a.position - b.position) }));
        return true;
      } catch (err) {
        failed(err, "Couldn't bring the row back");
        return false;
      }
    },
    [id, patchLocal, failed],
  );

  /** The row goes at once; the notice offers to undo it, and the journal menu keeps it for 30 days. */
  const deleteRow = useCallback(
    (entryId: string) => {
      patchLocal((_, entries) => ({ entries: entries.filter((e) => e.id !== entryId) }));
      const deleted = deleteEntry(id, entryId).then(
        () => true,
        (err) => {
          failed(err, "Couldn't delete the row");
          return false;
        },
      );
      push({
        title: "Row deleted",
        duration: 10_000,
        action: { label: "Undo", onClick: () => void deleted.then((ok) => ok && restoreRow(entryId)) },
      });
    },
    [id, patchLocal, failed, push, restoreRow],
  );

  const makeMain = useCallback(async () => {
    try {
      const journal = await makeMainJournal(id);
      patchLocal((j) => ({ journal: { ...j, isMain: journal.isMain } }));
      push({ tone: "success", title: "This is now your main journal", description: "The Journal page opens it, and chart screenshots go to it." });
    } catch (err) {
      failed(err);
    }
  }, [id, patchLocal, failed, push]);

  const moveRow = useCallback(
    (entryId: string, position: number) => {
      patchLocal((_, entries) => ({ entries: entries.map((e) => (e.id === entryId ? { ...e, position } : e)).sort((a, b) => a.position - b.position) }));
      updateEntry(id, entryId, { position }).catch((err) => failed(err));
    },
    [id, patchLocal, failed],
  );

  /** Uploads pictures into a row's picture cell, after the ones already there. */
  const addImages = useCallback(
    async (entryId: string, columnId: string, files: Blob[]) => {
      const images = files.filter((f) => f.type.startsWith("image/"));
      if (!images.length) {
        push({ tone: "error", title: "Only pictures can go here", description: "Paste or drop a PNG, JPEG, WebP or GIF." });
        return;
      }
      const toastId = push({ tone: "info", title: images.length > 1 ? `Uploading ${images.length} pictures…` : "Uploading picture…", duration: 0 });
      try {
        const ids: string[] = [];
        for (const file of images) ids.push(await uploadImage(id, file, entryId));
        const s = latest.current;
        const current = s.status === "ready" ? s.entries.find((e) => e.id === entryId)?.values[columnId] : null;
        await setCell(entryId, columnId, [...(Array.isArray(current) ? current : []), ...ids]);
        push({ tone: "success", title: ids.length > 1 ? `${ids.length} pictures added` : "Picture added", id: toastId });
      } catch (err) {
        push({ tone: "error", title: "Couldn't upload the picture", description: humanizeApiError(err), id: toastId });
      }
    },
    [id, push, setCell],
  );

  const uploadCover = useCallback(
    async (file: Blob) => {
      try {
        const imageId = await uploadImage(id, file, null);
        setPage({ cover: { kind: "image", imageId } });
      } catch (err) {
        push({ tone: "error", title: "Couldn't upload the cover", description: humanizeApiError(err) });
      }
    },
    [id, push, setPage],
  );

  return { state, reload: load, setPage, setColumns, setView, setCell, addRow, duplicateRow, deleteRow, restoreRow, makeMain, moveRow, addImages, uploadCover };
}

export type JournalActions = Omit<ReturnType<typeof useJournal>, "state" | "reload">;
