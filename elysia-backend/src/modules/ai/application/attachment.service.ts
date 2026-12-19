// Files the user gives the assistant: kept once, read once (text out of documents, a note about
// each file written by a model in the background), then used by turns and tools.
import {
  ATTACHMENT_LIMITS, cleanExtractedText, cleanFileName, cleanSummary, decodeText, sniffFile, type AttachmentKind,
} from '../domain/attachments';
import { containsSensitive } from '../domain/memory';
import type { Attachment, AttachmentDescriber, AttachmentRepository, Clock, TurnAttachments, TurnFile } from './ports';

export type AttachmentErrorCode = 'VALIDATION_ERROR' | 'NOT_FOUND' | 'LIMIT_REACHED';

export class AttachmentError extends Error {
  constructor(readonly code: AttachmentErrorCode, message: string) {
    super(message);
    this.name = 'AttachmentError';
  }
}

/** What the app gets back about a file. */
export type AttachmentView = Pick<Attachment, 'id' | 'fileName' | 'kind' | 'contentType' | 'byteSize' | 'pages' | 'summary' | 'status' | 'createdAt'> & { sent: boolean };
const view = (a: Attachment): AttachmentView => ({
  id: a.id, fileName: a.fileName, kind: a.kind, contentType: a.contentType, byteSize: a.byteSize, pages: a.pages,
  summary: a.summary, status: a.status, createdAt: a.createdAt, sent: !!a.sentAt,
});

export const dataUrl = (contentType: string, bytes: Uint8Array) => `data:${contentType};base64,${Buffer.from(bytes).toString('base64')}`;

type Deps = {
  repository: AttachmentRepository;
  /** Absent: files keep no note, and later turns see their names (and a document's opening lines). */
  describer?: AttachmentDescriber;
  readPdf: (bytes: Uint8Array) => Promise<{ text: string; pages: number }>;
  /** Mem0: the note goes in like a user message, so lasting facts in a file are remembered. */
  observe?: (userId: string, content: string) => Promise<void>;
  clock: Clock;
  log?: (message: string, error?: unknown) => void;
};

export class AttachmentService implements TurnAttachments {
  private readonly working = new Set<Promise<void>>();
  /** Notes being written, by file id. */
  private readonly notes = new Map<string, Promise<void>>();

  constructor(private readonly deps: Deps) {}

  private get repo() { return this.deps.repository; }

  /** Stores a file and starts writing its note. Rejects what is not a picture, PDF or text file. */
  async upload(userId: string, input: { fileName?: string; bytes: Uint8Array }): Promise<AttachmentView> {
    const fileName = cleanFileName(input.fileName);
    const sniffed = sniffFile(input.bytes, fileName);
    if (!sniffed.ok) throw new AttachmentError('VALIDATION_ERROR', sniffed.message);

    await this.repo.pruneUnsent(userId, new Date(this.deps.clock.now().getTime() - ATTACHMENT_LIMITS.unsentMs))
      .catch(error => this.deps.log?.('Pruning unsent uploads failed', error));
    const used = await this.repo.usage(userId);
    if (used.files >= ATTACHMENT_LIMITS.filesPerUser || used.bytes + input.bytes.length > ATTACHMENT_LIMITS.bytesPerUser) {
      throw new AttachmentError('LIMIT_REACHED', 'Your file storage for the assistant is full. Delete older uploads to add more.');
    }

    let text: string | null = null;
    let pages: number | null = null;
    if (sniffed.format === 'pdf') {
      try {
        const read = await this.deps.readPdf(input.bytes);
        text = cleanExtractedText(read.text) || null;
        pages = read.pages;
      } catch (error) {
        this.deps.log?.('Reading a PDF failed', error);
        throw new AttachmentError('VALIDATION_ERROR', 'This PDF could not be opened. It may be password-protected or damaged.');
      }
    } else if (sniffed.format === 'text') {
      text = cleanExtractedText(decodeText(input.bytes) ?? '') || null;
    }

    const describer = this.deps.describer;
    // A scan without text gets its note now: nothing more can be read from it.
    const unreadable = sniffed.kind === 'document' && !text;
    const saved = await this.repo.save({
      userId, kind: sniffed.kind, fileName, contentType: sniffed.contentType, bytes: input.bytes, text, pages,
      status: describer && !unreadable ? 'processing' : 'ready',
      summary: unreadable ? UNREADABLE_NOTE : describer ? null : fallbackSummary(text),
    });
    if (describer && !unreadable) {
      const note = this.describe(saved, { image: sniffed.kind === 'image' ? dataUrl(sniffed.contentType, input.bytes) : undefined, text });
      this.notes.set(saved.id, note);
      void note.finally(() => this.notes.delete(saved.id));
      this.track(note);
    }
    return view(saved);
  }

  private track(work: Promise<void>) {
    this.working.add(work);
    void work.finally(() => this.working.delete(work));
  }

  /** Resolves when every note being written now is done (tests, shutdown). */
  async idle() {
    while (this.working.size) await Promise.all([...this.working]);
  }

  private async describe(file: Attachment, content: { image?: string; text: string | null }) {
    let summary: string | null = null;
    try {
      summary = cleanSummary(await this.deps.describer!.describe({ kind: file.kind, fileName: file.fileName, image: content.image, text: content.text ?? undefined, pages: file.pages })) || null;
    } catch (error) {
      this.deps.log?.(`Describing upload ${file.id} failed`, error);
    }
    await this.repo.setSummary(file.id, summary ?? fallbackSummary(content.text), summary || file.kind === 'document' ? 'ready' : 'failed')
      .catch(error => this.deps.log?.('Saving an upload note failed', error));
  }

  /** The note goes to long-term memory once the file has gone with a question (an abandoned upload is not something they told the assistant). */
  private remember(userId: string, files: Attachment[]) {
    const observe = this.deps.observe;
    if (!observe) return;
    for (const f of files) {
      if (!f.summary || f.summary === UNREADABLE_NOTE || containsSensitive(f.summary)) continue;
      void observe(userId, `I shared "${f.fileName}" with my trading assistant. It shows: ${f.summary}`)
        .catch(error => this.deps.log?.('Memory observe failed', error));
    }
  }

  async list(userId: string, limit = 50) {
    return (await this.repo.search(userId, { limit: Math.min(Math.max(limit, 1), 100) })).map(view);
  }

  async get(userId: string, id: string) {
    const [file] = await this.repo.find(userId, [id]);
    return file ? view(file) : null;
  }

  data(userId: string, id: string) {
    return this.repo.data(userId, id);
  }

  remove(userId: string, id: string) {
    return this.repo.remove(userId, id);
  }

  // ---- For assistant turns -------------------------------------------------------------------

  async forTurn(userId: string, conversationId: string, ids: string[]): Promise<TurnFile[]> {
    const unique = [...new Set(ids)];
    if (unique.length > ATTACHMENT_LIMITS.perMessage) throw new AttachmentError('VALIDATION_ERROR', `Attach up to ${ATTACHMENT_LIMITS.perMessage} files to one message.`);
    const found = await this.repo.findWithText(userId, unique);
    const byId = new Map(found.map(f => [f.id, f]));
    const files = unique.map(id => byId.get(id));
    if (files.some(f => !f || (f.sentAt && f.conversationId !== conversationId))) {
      throw new AttachmentError('NOT_FOUND', 'One of the attached files is gone or belongs to another chat. Attach it again.');
    }
    return Promise.all(files.map(async f => {
      const bytes = f!.kind === 'image' ? await this.repo.data(userId, f!.id) : null;
      return {
        id: f!.id, fileName: f!.fileName, kind: f!.kind, contentType: f!.contentType, pages: f!.pages,
        summary: f!.summary, text: f!.text, image: bytes ? dataUrl(bytes.contentType, bytes.data) : null,
      };
    }));
  }

  async markSent(userId: string, ids: string[], conversationId: string, messageId: string) {
    if (!ids.length) return;
    // Only files going out for the first time are new to memory (an edited question resends them).
    const first = (await this.repo.find(userId, ids)).filter(f => !f.sentAt).map(f => f.id);
    await this.repo.markSent(ids, { conversationId, messageId, sentAt: this.deps.clock.now() });
    if (!this.deps.observe || !first.length) return;
    // Notes still being written go to memory once they are done.
    this.track((async () => {
      await Promise.all(first.map(id => this.notes.get(id)));
      this.remember(userId, await this.repo.find(userId, first));
    })().catch(error => this.deps.log?.('Remembering uploads failed', error)));
  }

  async summaries(userId: string, ids: string[]) {
    const rows = await this.repo.find(userId, ids);
    return new Map(rows.map(r => [r.id, r.summary]));
  }

  recent(userId: string, limit: number, excludeIds: string[]) {
    return this.repo.recent(userId, limit, excludeIds);
  }

  /** For tools: earlier files matching a query. */
  search(userId: string, options: { query?: string; kind?: AttachmentKind; limit: number; excludeIds?: string[] }) {
    return this.repo.search(userId, options);
  }

  async text(userId: string, id: string) {
    const [file] = await this.repo.findWithText(userId, [id]);
    return file ?? null;
  }
}

const UNREADABLE_NOTE = 'No text could be read from this file (probably a scan or pictures only).';

/** Without a model, a document's opening lines stand in for its note. */
function fallbackSummary(text: string | null): string | null {
  if (!text) return null;
  return cleanSummary(`Starts with: ${text.replace(/\s+/g, ' ').slice(0, 300)}`);
}
