// Journals: Notion-style trading journals (elysia-backend modules/journal).
import { shrinkImage } from "../image-shrink";
import { apiFetch } from "./client";

export type ColumnType = "title" | "text" | "number" | "date" | "select" | "multi_select" | "checkbox" | "url" | "images";
export type Color = "default" | "gray" | "brown" | "orange" | "yellow" | "green" | "blue" | "purple" | "pink" | "red";
export const COLORS: Color[] = ["default", "gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"];

export type SelectOption = { id: string; label: string; color: Color };
export type Column = { id: string; name: string; type: ColumnType; options?: SelectOption[]; width?: number };
export type Cover = { kind: "gradient"; value: string } | { kind: "image"; imageId: string };
export const GRADIENTS = ["gold", "sunset", "ocean", "forest", "dusk", "graphite", "candles", "aurora"] as const;

export type FilterOp = "is" | "is_not" | "contains" | "not_contains" | "empty" | "not_empty" | "gt" | "lt" | "checked" | "unchecked";
export type SortRule = { columnId: string; dir: "asc" | "desc" };
export type FilterRule = { columnId: string; op: FilterOp; value?: string };
export type View = { sorts?: SortRule[]; filters?: FilterRule[]; hidden?: string[]; wrap?: boolean };

export type CellValue = string | number | boolean | string[] | null;
export type Values = Record<string, CellValue>;

export type Journal = {
  id: string;
  title: string;
  icon: string | null;
  description: string | null;
  cover: Cover | null;
  columns: Column[];
  view: View;
  /** The journal the Journal page opens; one per user. */
  isMain: boolean;
  createdAt: string;
  updatedAt: string;
};
export type JournalSummary = Pick<Journal, "id" | "title" | "icon" | "cover" | "isMain" | "updatedAt"> & { entryCount: number };
export type Entry = { id: string; position: number; values: Values; createdAt: string; updatedAt: string };

const BASE = "/api/v1/journals";

/** The user's journals, the main one first. */
export const listJournals = () =>
  apiFetch<{ journals: JournalSummary[] }>(BASE).then((r) => r.journals.sort((a, b) => Number(b.isMain) - Number(a.isMain)));
/** The user's main journal; the server creates it the first time only. */
export const openMainJournal = () => apiFetch<{ journal: Journal }>(`${BASE}/main`, { method: "POST" }).then((r) => r.journal);
export const makeMainJournal = (id: string) => apiFetch<{ journal: Journal }>(`${BASE}/${id}/main`, { method: "POST" }).then((r) => r.journal);
export const createJournal = (body: { template?: "live" | "blank"; title?: string }) =>
  apiFetch<{ journal: Journal; entries: Entry[] }>(BASE, { method: "POST", body });
export const getJournal = (id: string, signal?: AbortSignal) => apiFetch<{ journal: Journal; entries: Entry[] }>(`${BASE}/${id}`, { signal });
export const updateJournal = (
  id: string,
  body: Partial<{ title: string; icon: string | null; description: string | null; cover: Cover | null; columns: Column[]; view: View }>,
) => apiFetch<{ journal: Journal; entries?: Entry[] }>(`${BASE}/${id}`, { method: "PATCH", body });
export const deleteJournal = (id: string) => apiFetch<void>(`${BASE}/${id}`, { method: "DELETE" });

export const createEntry = (journalId: string, body: { values?: Values; position?: number }) =>
  apiFetch<{ entry: Entry }>(`${BASE}/${journalId}/entries`, { method: "POST", body }).then((r) => r.entry);
export const updateEntry = (journalId: string, entryId: string, body: { values?: Values; position?: number }) =>
  apiFetch<{ entry: Entry }>(`${BASE}/${journalId}/entries/${entryId}`, { method: "PATCH", body }).then((r) => r.entry);
export const duplicateEntry = (journalId: string, entryId: string) =>
  apiFetch<{ entry: Entry }>(`${BASE}/${journalId}/entries/${entryId}/duplicate`, { method: "POST" }).then((r) => r.entry);
export const deleteEntry = (journalId: string, entryId: string) =>
  apiFetch<void>(`${BASE}/${journalId}/entries/${entryId}`, { method: "DELETE" });

/** Rows deleted in the last 30 days, latest first. */
export const listDeletedEntries = (journalId: string) =>
  apiFetch<{ entries: (Entry & { deletedAt: string })[] }>(`${BASE}/${journalId}/deleted`).then((r) => r.entries);
export const restoreEntry = (journalId: string, entryId: string) =>
  apiFetch<{ entry: Entry }>(`${BASE}/${journalId}/entries/${entryId}/restore`, { method: "POST" }).then((r) => r.entry);

/** The picture's address; the session cookie lets <img> load it. */
export const imageUrl = (id: string) => `${BASE}/images/${id}`;

/** Screenshots are shrunk to this longest side before upload (charts stay readable, rows load fast). */
const MAX_SIDE = 1800;

/** A picture from a file, a paste or a drop, shrunk and re-encoded in the browser, then stored. */
export async function uploadImage(journalId: string, file: Blob, entryId: string | null): Promise<string> {
  const image = await shrinkImage(file, MAX_SIDE);
  const r = await apiFetch<{ id: string }>(`${BASE}/${journalId}/images`, { method: "POST", body: { image, entryId } });
  return r.id;
}
