// Journal use cases: Notion-style trading journals (a page with a table whose columns the user
// defines), their rows, and the pictures in them.
import {
  cellText, checkColumns, checkCover, checkValues, cleanView, decodeImage, imagesIn, JOURNAL_LIMITS, migrateValues,
  TEMPLATES, type Column, type Cover, type TemplateId, type Values, type View,
} from '../domain/journal';
import type { Entry, Journal, JournalFields, JournalRepository } from './ports';

export type JournalErrorCode = 'NOT_FOUND' | 'VALIDATION_ERROR' | 'LIMIT_REACHED';

export class JournalError extends Error {
  constructor(public readonly code: JournalErrorCode, message: string, public readonly fields?: Record<string, string>) {
    super(message);
  }
}

const notFound = (what = 'Journal') => new JournalError('NOT_FOUND', `${what} not found.`);
const invalid = (fields: Record<string, string>) => new JournalError('VALIDATION_ERROR', Object.values(fields)[0] ?? 'Invalid input.', fields);

/** An upload stays this long before a save must reference it (the row is saved after the upload). */
const UPLOAD_GRACE_MS = 60 * 60 * 1000;

/** A deleted row can be brought back for this long. */
const KEEP_DELETED_MS = 30 * 24 * 60 * 60 * 1000;

const fromTemplate = (template: (typeof TEMPLATES)[TemplateId], title?: string) => ({
  title: title?.trim().slice(0, 120) || template.title,
  icon: template.icon,
  description: null,
  cover: template.cover,
  columns: structuredClone(template.columns) as Column[],
  view: {},
});

export type JournalPatch = {
  title?: string;
  icon?: string | null;
  description?: string | null;
  cover?: unknown;
  columns?: unknown;
  view?: unknown;
};

export class JournalService {
  constructor(private readonly deps: { repository: JournalRepository }) {}

  private get repo() { return this.deps.repository; }

  list(userId: string) {
    return this.repo.list(userId);
  }

  async create(userId: string, input: { template?: TemplateId; title?: string }) {
    if ((await this.repo.count(userId)) >= JOURNAL_LIMITS.journalsPerUser) {
      throw new JournalError('LIMIT_REACHED', `You can keep up to ${JOURNAL_LIMITS.journalsPerUser} journals.`);
    }
    const journal = await this.repo.create(userId, fromTemplate(TEMPLATES[input.template ?? 'live'], input.title));
    return { journal, entries: [] as Entry[] };
  }

  /** The user's main journal; created from the Live Journal layout the first time, never again after that. */
  async openMain(userId: string) {
    return { journal: await this.repo.openMain(userId, fromTemplate(TEMPLATES.live)) };
  }

  async setMain(userId: string, journalId: string) {
    const journal = await this.repo.setMain(userId, journalId);
    if (!journal) throw notFound();
    return { journal };
  }

  async get(userId: string, journalId: string) {
    const journal = await this.repo.get(userId, journalId);
    if (!journal) throw notFound();
    return { journal, entries: await this.repo.entries(journal.id) };
  }

  /** Page fields, columns and view. When the columns change every row is converted to match. */
  async update(userId: string, journalId: string, patch: JournalPatch): Promise<{ journal: Journal; entries?: Entry[] }> {
    const current = await this.repo.get(userId, journalId);
    if (!current) throw notFound();

    const fields: JournalFields = {};
    const errors: Record<string, string> = {};
    if (patch.title !== undefined) fields.title = patch.title.trim().slice(0, 120) || 'Untitled';
    if (patch.icon !== undefined) fields.icon = patch.icon?.trim() ? [...patch.icon.trim()].slice(0, 4).join('') : null;
    if (patch.description !== undefined) fields.description = patch.description?.trim() ? patch.description.slice(0, 2000) : null;
    let oldCover: Cover | null = null;
    if (patch.cover !== undefined) {
      const cover = checkCover(patch.cover);
      if (cover.ok) { fields.cover = cover.value; oldCover = current.cover; } else Object.assign(errors, cover.errors);
    }
    let columns: Column[] | undefined;
    if (patch.columns !== undefined) {
      const checked = checkColumns(patch.columns);
      if (checked.ok) columns = checked.value; else Object.assign(errors, checked.errors);
    }
    if (Object.keys(errors).length) throw invalid(errors);
    if (patch.view !== undefined) fields.view = cleanView(patch.view, columns ?? current.columns);

    let journal = current;
    let entries: Entry[] | undefined;
    if (columns) {
      const view: View = cleanView(fields.view ?? current.view, columns);
      const after = columns;
      const result = await this.repo.replaceColumns(userId, journalId, after, view, (before, values) => migrateValues(before, after, values));
      if (!result) throw notFound();
      journal = result.journal;
      entries = result.entries;
      delete fields.view;
    }
    if (Object.keys(fields).length) {
      const updated = await this.repo.update(userId, journalId, fields);
      if (!updated) throw notFound();
      journal = updated;
    }
    if (patch.cover !== undefined) {
      const keep = journal.cover?.kind === 'image' ? [journal.cover.imageId] : [];
      const removed = oldCover?.kind === 'image' ? [oldCover.imageId] : [];
      await this.repo.pruneImages(journal.id, null, keep, removed, UPLOAD_GRACE_MS);
    }
    return entries ? { journal, entries } : { journal };
  }

  async remove(userId: string, journalId: string) {
    if (!(await this.repo.remove(userId, journalId))) throw notFound();
  }

  private async journalOf(userId: string, journalId: string) {
    const journal = await this.repo.get(userId, journalId);
    if (!journal) throw notFound();
    return journal;
  }

  async createEntry(userId: string, journalId: string, input: { values?: unknown; position?: number }) {
    const journal = await this.journalOf(userId, journalId);
    if ((await this.repo.entryCount(journal.id)) >= JOURNAL_LIMITS.entries) {
      throw new JournalError('LIMIT_REACHED', `A journal holds up to ${JOURNAL_LIMITS.entries} rows.`);
    }
    const values = checkValues(journal.columns, input.values ?? {});
    if (!values.ok) throw invalid(values.errors);
    // A new row has no pictures of its own yet (they are uploaded against the row once it exists).
    if (imagesIn(journal.columns, values.value).length) throw invalid({ values: 'Add pictures after the row is created.' });
    const clean = Object.fromEntries(Object.entries(values.value).filter(([, v]) => v !== null)) as Values;
    const position = input.position ?? (await this.repo.nextPosition(journal.id));
    return this.repo.createEntry(userId, journal.id, { position, values: clean });
  }

  async updateEntry(userId: string, journalId: string, entryId: string, input: { values?: unknown; position?: number }) {
    const journal = await this.journalOf(userId, journalId);
    let values: Values | undefined;
    if (input.values !== undefined) {
      const checked = checkValues(journal.columns, input.values);
      if (!checked.ok) throw invalid(checked.errors);
      values = checked.value;
    }
    const result = await this.repo.updateEntry(journal.id, entryId, { values, position: input.position });
    if (!result) throw notFound('Row');
    if (values && Object.keys(values).some(k => journal.columns.find(c => c.id === k)?.type === 'images')) {
      const before = imagesIn(journal.columns, result.before.values);
      const after = imagesIn(journal.columns, result.after.values);
      await this.repo.pruneImages(journal.id, entryId, after, before.filter(id => !after.includes(id)), UPLOAD_GRACE_MS);
    }
    return result.after;
  }

  /** A copy of the row right below it, pictures included. */
  async duplicateEntry(userId: string, journalId: string, entryId: string) {
    const journal = await this.journalOf(userId, journalId);
    const source = await this.repo.getEntry(journal.id, entryId);
    if (!source) throw notFound('Row');
    if ((await this.repo.entryCount(journal.id)) >= JOURNAL_LIMITS.entries) {
      throw new JournalError('LIMIT_REACHED', `A journal holds up to ${JOURNAL_LIMITS.entries} rows.`);
    }
    const entries = await this.repo.entries(journal.id);
    const next = entries[entries.findIndex(e => e.id === source.id) + 1];
    const position = next ? (source.position + next.position) / 2 : source.position + 1024;
    const pictureColumns = new Set(journal.columns.filter(c => c.type === 'images').map(c => c.id));
    const plain = Object.fromEntries(Object.entries(source.values).filter(([k]) => !pictureColumns.has(k))) as Values;
    const copy = await this.repo.createEntry(userId, journal.id, { position, values: plain });
    const pictures = imagesIn(journal.columns, source.values);
    if (!pictures.length) return copy;
    const ids = await this.repo.copyImages(source.id, copy.id, pictures);
    const withPictures: Values = {};
    for (const id of pictureColumns) {
      const list = source.values[id];
      if (Array.isArray(list)) withPictures[id] = list.map(p => ids.get(p)).filter((p): p is string => !!p);
    }
    const result = await this.repo.updateEntry(journal.id, copy.id, { values: withPictures });
    return result?.after ?? copy;
  }

  /** The row is hidden and kept for 30 days, so a delete can be undone. */
  async removeEntry(userId: string, journalId: string, entryId: string) {
    const journal = await this.journalOf(userId, journalId);
    if (!(await this.repo.removeEntry(journal.id, entryId))) throw notFound('Row');
    await this.repo.purgeDeleted(journal.id, new Date(Date.now() - KEEP_DELETED_MS));
  }

  async deletedEntries(userId: string, journalId: string) {
    const journal = await this.journalOf(userId, journalId);
    const cutoff = Date.now() - KEEP_DELETED_MS;
    return (await this.repo.deletedEntries(journal.id)).filter(e => e.deletedAt.getTime() > cutoff);
  }

  async restoreEntry(userId: string, journalId: string, entryId: string) {
    const journal = await this.journalOf(userId, journalId);
    if ((await this.repo.entryCount(journal.id)) >= JOURNAL_LIMITS.entries) {
      throw new JournalError('LIMIT_REACHED', `A journal holds up to ${JOURNAL_LIMITS.entries} rows.`);
    }
    const entry = await this.repo.restoreEntry(journal.id, entryId);
    if (!entry) throw notFound('Row');
    return entry;
  }

  /** Stores a picture for a row (entryId) or for the cover (no entryId). Returns its id. */
  async uploadImage(userId: string, journalId: string, input: { image: string; entryId?: string | null }) {
    const journal = await this.journalOf(userId, journalId);
    if (input.entryId && !(await this.repo.getEntry(journal.id, input.entryId))) throw notFound('Row');
    if ((await this.repo.imageCount(userId)) >= JOURNAL_LIMITS.imagesPerUser) {
      throw new JournalError('LIMIT_REACHED', `You can keep up to ${JOURNAL_LIMITS.imagesPerUser} journal pictures.`);
    }
    const decoded = decodeImage(input.image);
    if (!decoded.ok) throw invalid({ image: decoded.message });
    const id = await this.repo.saveImage({ userId, journalId: journal.id, entryId: input.entryId ?? null, contentType: decoded.contentType, bytes: decoded.bytes });
    return { id };
  }

  image(userId: string, imageId: string) {
    return this.repo.image(userId, imageId);
  }

  /**
   * Rows as text for the assistant: every filled cell by column name, and the row's picture ids.
   * Newest change first; `query` keeps rows where some cell contains it.
   */
  async searchRows(userId: string, options: { query?: string; journalId?: string; limit: number }) {
    const query = options.query?.trim().toLowerCase();
    const journals = (await this.repo.list(userId)).filter(j => !options.journalId || j.id === options.journalId);
    const rows: { journal: { id: string; title: string }; rowId: string; updatedAt: Date; cells: { column: string; value: string }[]; pictures: string[] }[] = [];
    for (const summary of journals) {
      const journal = await this.repo.get(userId, summary.id);
      if (!journal) continue;
      for (const entry of await this.repo.entries(journal.id)) {
        const cells: { column: string; value: string }[] = [];
        const pictures: string[] = [];
        for (const column of journal.columns) {
          const value = entry.values[column.id];
          if (value === undefined || value === null) continue;
          if (column.type === 'images') { pictures.push(...(value as string[])); continue; }
          const text = cellText(column, value).trim();
          if (text) cells.push({ column: column.name, value: text.slice(0, 2000) });
        }
        if (query && !cells.some(c => c.value.toLowerCase().includes(query) || c.column.toLowerCase().includes(query))) continue;
        if (!cells.length && !pictures.length) continue;
        rows.push({ journal: { id: journal.id, title: journal.title }, rowId: entry.id, updatedAt: entry.updatedAt, cells, pictures });
      }
    }
    return rows.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()).slice(0, options.limit);
  }
}
