// Ports for the journal module: storage behind `JournalRepository`.
import type { Column, Cover, Values, View } from '../domain/journal';

export type Journal = {
  id: string;
  title: string;
  icon: string | null;
  description: string | null;
  cover: Cover | null;
  columns: Column[];
  view: View;
  /** The journal the Journal page opens; at most one per user. */
  isMain: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type JournalSummary = Pick<Journal, 'id' | 'title' | 'icon' | 'cover' | 'isMain' | 'updatedAt'> & { entryCount: number };

export type Entry = { id: string; position: number; values: Values; createdAt: Date; updatedAt: Date };

/** A deleted row that can still be brought back. */
export type DeletedEntry = Entry & { deletedAt: Date };

export type JournalFields = Partial<Pick<Journal, 'title' | 'icon' | 'description' | 'cover' | 'view'>>;

export type NewJournal = Omit<Journal, 'id' | 'isMain' | 'createdAt' | 'updatedAt'>;

export interface JournalRepository {
  list(userId: string): Promise<JournalSummary[]>;
  count(userId: string): Promise<number>;
  create(userId: string, journal: NewJournal): Promise<Journal>;
  /** The user's main journal: the one marked, else the fullest one, else `first`, which is then created. Marks it. */
  openMain(userId: string, first: NewJournal): Promise<Journal>;
  /** Marks another journal as the main one. */
  setMain(userId: string, journalId: string): Promise<Journal | null>;
  /** Null when it doesn't exist or isn't this user's. */
  get(userId: string, journalId: string): Promise<Journal | null>;
  update(userId: string, journalId: string, fields: JournalFields): Promise<Journal | null>;
  /**
   * Replaces the columns and rewrites every row's values with `migrate`, in one transaction.
   * Returns the journal, the new rows and the picture ids no row uses any more.
   */
  replaceColumns(
    userId: string,
    journalId: string,
    columns: Column[],
    view: View,
    migrate: (before: Column[], values: Values) => { values: Values; droppedImages: string[] },
  ): Promise<{ journal: Journal; entries: Entry[]; droppedImages: string[] } | null>;
  remove(userId: string, journalId: string): Promise<boolean>;

  entries(journalId: string): Promise<Entry[]>;
  entryCount(journalId: string): Promise<number>;
  /** Position after the last row. */
  nextPosition(journalId: string): Promise<number>;
  createEntry(userId: string, journalId: string, entry: { position: number; values: Values }): Promise<Entry>;
  getEntry(journalId: string, entryId: string): Promise<Entry | null>;
  /** Merges the cells (null clears) under a row lock, so two quick edits of one row don't lose either. */
  updateEntry(journalId: string, entryId: string, change: { values?: Values; position?: number }): Promise<{ before: Entry; after: Entry } | null>;
  /** Hides the row; `restoreEntry` brings it back. */
  removeEntry(journalId: string, entryId: string): Promise<boolean>;
  restoreEntry(journalId: string, entryId: string): Promise<Entry | null>;
  /** Deleted rows that can be brought back, latest first. */
  deletedEntries(journalId: string): Promise<DeletedEntry[]>;
  /** Removes rows deleted before `before` for good, pictures included. */
  purgeDeleted(journalId: string, before: Date): Promise<void>;

  imageCount(userId: string): Promise<number>;
  saveImage(image: { userId: string; journalId: string; entryId: string | null; contentType: string; bytes: Uint8Array }): Promise<string>;
  /** Copies a row's pictures onto another row; returns old id → new id. */
  copyImages(fromEntryId: string, toEntryId: string, ids: string[]): Promise<Map<string, string>>;
  image(userId: string, imageId: string): Promise<{ contentType: string; data: Uint8Array } | null>;
  /**
   * Deletes pictures of a row (entryId) or of the journal's cover (entryId null) except `keep`: those
   * in `removed` at once, any other only once it is older than `graceMs` (an upload not saved yet).
   */
  pruneImages(journalId: string, entryId: string | null, keep: string[], removed: string[], graceMs: number): Promise<void>;
}

export interface Clock { now(): Date }
