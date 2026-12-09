// The terminal's saved documents, with the same rules as its own server
// (terminal-charts server/main.py, "user documents"): fixed kinds, a 5 MB cap, sharing only for scripts
// and ideas, and earlier versions kept for scripts and strategies.
import type { TerminalDoc, TerminalDocRepository } from './ports';

export const DOC_KINDS = [
  'workspace', 'watchlist', 'template', 'drawing_template', 'indicator_template', 'script',
  'strategy', 'journal', 'portfolio', 'settings', 'replay', 'idea',
] as const;
const SHAREABLE = new Set(['script', 'idea']);
const VERSIONED = new Set(['script', 'strategy']);
const MAX_JSON_CHARS = 5_000_000;
const VISIBILITIES = ['private', 'public', 'protected'] as const;

export type TerminalDocErrorCode = 'UNKNOWN_KIND' | 'NOT_FOUND' | 'TOO_LARGE';
export class TerminalDocError extends Error {
  constructor(readonly code: TerminalDocErrorCode, message: string) {
    super(message);
    this.name = 'TerminalDocError';
  }
}

const seconds = (d: Date) => d.getTime() / 1000;
const visibilityOf = (value: unknown, fallback: TerminalDoc['visibility']): TerminalDoc['visibility'] =>
  (VISIBILITIES as readonly unknown[]).includes(value) ? value as TerminalDoc['visibility'] : fallback;
const nameOf = (value: unknown, fallback: string) => String(value ?? fallback).slice(0, 120);

function checkSize(data: unknown) {
  if ((JSON.stringify(data) ?? '').length > MAX_JSON_CHARS) throw new TerminalDocError('TOO_LARGE', 'Document too large');
}

export class TerminalDocsService {
  constructor(private readonly repo: TerminalDocRepository) {}

  private kind(kind: string) {
    if (!(DOC_KINDS as readonly string[]).includes(kind)) throw new TerminalDocError('UNKNOWN_KIND', 'Unknown document type');
    return kind;
  }

  async list(userId: string, kind: string, includeData: boolean) {
    const docs = await this.repo.list(userId, this.kind(kind));
    return docs.map(d => ({
      id: d.id, name: d.name, visibility: d.visibility, version: d.version, updated: seconds(d.updatedAt),
      ...(includeData ? { data: d.data } : {}),
    }));
  }

  async get(userId: string, kind: string, id: number) {
    const d = await this.repo.get(userId, this.kind(kind), id);
    if (!d) throw new TerminalDocError('NOT_FOUND', 'Not found');
    return { id: d.id, user_id: d.userId, kind: d.kind, name: d.name, data: d.data, visibility: d.visibility, version: d.version, updated: seconds(d.updatedAt) };
  }

  async create(userId: string, kind: string, body: { name?: unknown; data?: unknown; visibility?: unknown }) {
    this.kind(kind);
    const data = body.data ?? {};
    checkSize(data);
    const visibility = SHAREABLE.has(kind) ? visibilityOf(body.visibility, 'private') : 'private';
    return { id: await this.repo.create({ userId, kind, name: nameOf(body.name, 'Untitled'), data, visibility }) };
  }

  async update(userId: string, kind: string, id: number, body: { name?: unknown; data?: unknown; visibility?: unknown }) {
    const current = await this.repo.get(userId, this.kind(kind), id);
    if (!current) throw new TerminalDocError('NOT_FOUND', 'Not found');
    const hasData = body.data !== undefined;
    const data = hasData ? body.data : current.data;
    if (hasData) checkSize(data);
    const visibility = SHAREABLE.has(kind) ? visibilityOf(body.visibility, current.visibility) : 'private';
    const ok = await this.repo.update(userId, kind, id, { name: nameOf(body.name, current.name), data, visibility }, hasData && VERSIONED.has(kind));
    if (!ok) throw new TerminalDocError('NOT_FOUND', 'Not found');
    return { ok: true };
  }

  async delete(userId: string, kind: string, id: number) {
    await this.repo.delete(userId, this.kind(kind), id);
    return { ok: true };
  }

  async versions(userId: string, kind: string, id: number) {
    this.kind(kind);
    const rows = await this.repo.versions(userId, id, 50);
    return rows.map(v => ({ id: v.id, version: v.version, saved: seconds(v.savedAt), data: v.data }));
  }

  /** Scripts other users shared. Protected scripts can be used but their source is not listed. */
  async library() {
    const rows = await this.repo.libraryScripts(200);
    return rows.map(r => {
      const data = (r.data ?? {}) as { description?: unknown; source?: unknown };
      return {
        id: r.id, name: r.name, visibility: r.visibility, updated: seconds(r.updatedAt), author: r.author,
        description: typeof data.description === 'string' ? data.description : '',
        ...(r.visibility === 'public' ? { source: typeof data.source === 'string' ? data.source : '' } : {}),
      };
    });
  }

  async useLibraryScript(id: number) {
    const r = await this.repo.libraryScript(id);
    if (!r) throw new TerminalDocError('NOT_FOUND', 'Not found');
    const source = (r.data as { source?: unknown } | null)?.source;
    return { name: r.name, source: typeof source === 'string' ? source : '', protected: r.visibility === 'protected' };
  }
}
