import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { aiAttachments } from '../../src/db/schema';
import { AiProviderError } from '../../src/modules/ai';
import { AttachmentService } from '../../src/modules/ai/application/attachment.service';
import {
  ATTACHMENT_LIMITS, cleanFileName, documentsForModel, historyAttachmentLine, sniffFile,
} from '../../src/modules/ai/domain/attachments';
import { DrizzleAttachmentRepository } from '../../src/modules/ai/infrastructure/drizzle-attachment.repository';
import { pdfText } from '../../src/modules/ai/infrastructure/pdf-text';
import { call, done, FakeDescriber, text, briefing } from '../helpers/fake-ai';
import { createTestApp } from '../helpers/test-app';
import { activeUser } from '../helpers/users';

const PNG_BYTES = Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001', 'hex');
const PNG = `data:image/png;base64,${PNG_BYTES.toString('base64')}`;
const JPEG = `data:image/jpeg;base64,${Buffer.from('ffd8ffe000104a46494600010100000100010000', 'hex').toString('base64')}`;
/** A one-page PDF whose only text is "Hello PDF". */
const PDF_SOURCE = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 44>>stream
BT /F1 24 Tf 20 100 Td (Hello PDF) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF`;
const PDF = `data:application/pdf;base64,${Buffer.from(PDF_SOURCE).toString('base64')}`;
const asText = (s: string, type = 'text/plain') => `data:${type};base64,${Buffer.from(s).toString('base64')}`;

let t: Awaited<ReturnType<typeof createTestApp>>;
let c: Awaited<ReturnType<typeof activeUser>>['c'];
beforeAll(async () => {
  t = await createTestApp();
  ({ c } = await activeUser(t));
});
afterAll(() => t.close());

const upload = async (name: string, data: string, http = c) => {
  const res = await http.post('/api/v1/ai/attachments', { name, data });
  await t.ai.attachments.idle();
  return res;
};
const newConversation = async (http = c) => (await http.post('/api/v1/ai/conversations', {})).body.id as string;
const ask = (id: string, content: string, extra: object = {}, http = c) =>
  http.post(`/api/v1/ai/conversations/${id}/messages`, { content, stream: false, ...extra });
const lastUser = (i: number) => t.model.requests[i]!.messages.filter(m => m.role === 'user').at(-1) as any;
const system = (i: number) => briefing(t.model.requests[i]!);

describe('what files are taken', () => {
  test('pictures, PDFs and text files by their bytes, not by the name or type claimed', () => {
    expect(sniffFile(PNG_BYTES, 'anything.jpg')).toMatchObject({ ok: true, kind: 'image', contentType: 'image/png' });
    expect(sniffFile(Buffer.from(PDF_SOURCE), 'x.bin')).toMatchObject({ ok: true, kind: 'document', contentType: 'application/pdf' });
    expect(sniffFile(Buffer.from('date,close\n2026-12-01,1.05'), 'prices.csv')).toMatchObject({ ok: true, contentType: 'text/csv' });
    expect(sniffFile(Buffer.from('# Plan'), 'plan.md')).toMatchObject({ ok: true, contentType: 'text/markdown' });
    expect(sniffFile(Buffer.from('<html>'), 'page.html').ok).toBe(false);
    expect(sniffFile(Buffer.from('fake png'), 'chart.png').ok).toBe(false);
    expect(sniffFile(Buffer.from([0x41, 0x00, 0x42]), 'notes.txt').ok).toBe(false);
    expect(sniffFile(new Uint8Array(ATTACHMENT_LIMITS.textBytes + 1).fill(65), 'big.txt').ok).toBe(false);
    expect(sniffFile(new Uint8Array(), 'empty.txt').ok).toBe(false);
  });

  test('names lose folders and anything that could pose as prompt structure', () => {
    expect(cleanFileName('C:\\Users\\me\\chart "1".png')).toBe('chart 1 .png');
    expect(cleanFileName('../../etc/passwd')).toBe('passwd');
    expect(cleanFileName('')).toBe('file');
    expect(cleanFileName(`${'a'.repeat(200)}.pdf`)).toHaveLength(ATTACHMENT_LIMITS.nameMaxChars);
  });

  test('document text shares one budget, and a cut says how to read on', () => {
    const out = documentsForModel([
      { id: 'a', fileName: 'long.txt', contentType: 'text/plain', text: 'x'.repeat(1000) },
      { id: 'b', fileName: 'short.csv', contentType: 'text/csv', text: 'date,close' },
      { id: 'c', fileName: 'scan.pdf', contentType: 'application/pdf', pages: 3, text: null },
    ], 600);
    expect(out).toContain('<<<document "long.txt" (text file, id a)');
    expect(out).toContain('[Cut here: 200 of 1000 characters shown. read_upload with this id and from=200 reads on.]');
    expect(out).toContain('<<<document "short.csv" (table (CSV), id b)\ndate,close\n>>>');
    expect(out).toContain('"scan.pdf" (PDF, 3 pages, id c)\n[No text could be read');
    expect(historyAttachmentLine([{ id: 'a', fileName: 'chart.png', kind: 'image', contentType: 'image/png', summary: 'EURUSD 1h\nuptrend' }]))
      .toBe('[Attached: "chart.png" (picture, id a): EURUSD 1h uptrend]');
  });

  test('PDF text comes out page by page', async () => {
    expect(await pdfText(Buffer.from(PDF_SOURCE))).toEqual({ text: '[Page 1]\nHello PDF', pages: 1 });
  });
});

describe('uploading', () => {
  test('a picture is kept, its note written in the background, and only its owner can load it', async () => {
    t.describer.calls = [];
    const res = await upload('EURUSD 1h.png', PNG);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ fileName: 'EURUSD 1h.png', kind: 'image', contentType: 'image/png', status: 'processing', sent: false });
    expect(t.describer.calls).toEqual([{ kind: 'image', fileName: 'EURUSD 1h.png', image: PNG, text: undefined, pages: null }]);
    const info = await c.get(`/api/v1/ai/attachments/${res.body.id}/info`);
    expect(info.body).toMatchObject({ status: 'ready', summary: 'A note about EURUSD 1h.png.' });

    const raw = await t.app.request(`/api/v1/ai/attachments/${res.body.id}`, { headers: { Cookie: c.cookie } });
    expect(raw.status).toBe(200);
    expect(raw.headers.get('content-type')).toBe('image/png');
    expect(raw.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new Uint8Array(await raw.arrayBuffer())).toEqual(new Uint8Array(PNG_BYTES));
    const stranger = (await activeUser(t)).c;
    expect((await stranger.get(`/api/v1/ai/attachments/${res.body.id}`)).status).toBe(404);
    expect((await stranger.delete(`/api/v1/ai/attachments/${res.body.id}`)).status).toBe(404);
  });

  test('a PDF close to the 50 MB limit is stored whole and read; one over it is refused', async () => {
    const { c } = await activeUser(t);
    // Padding in a comment, then the file's own ending again, so readers still find the page table.
    const padded = (size: number) => {
      const ending = PDF_SOURCE.slice(PDF_SOURCE.lastIndexOf('startxref'));
      return Buffer.concat([Buffer.from(`${PDF_SOURCE}\n%`), Buffer.alloc(size - PDF_SOURCE.length - ending.length - 3, 65), Buffer.from(`\n${ending}`)]);
    };
    const send = (file: Buffer) => c.post('/api/v1/ai/attachments', { name: 'book.pdf', data: `data:application/pdf;base64,${file.toString('base64')}` });
    const file = padded(ATTACHMENT_LIMITS.pdfBytes);
    expect(file.length).toBe(ATTACHMENT_LIMITS.pdfBytes);
    const saved = await send(file);
    expect(saved.status).toBe(201);
    expect(saved.body).toMatchObject({ kind: 'document', contentType: 'application/pdf', pages: 1 });
    const over = await send(padded(ATTACHMENT_LIMITS.pdfBytes + 1));
    expect(over.status).toBe(400);
    expect(JSON.stringify(over.body)).toContain('PDFs must be under 50 MB');
  }, 60_000);

  test('a PDF has its text read; a scan without text gets its note at once', async () => {
    t.describer.calls = [];
    const pdf = await upload('plan.pdf', PDF);
    expect(pdf.body).toMatchObject({ kind: 'document', contentType: 'application/pdf', pages: 1 });
    expect(t.describer.calls[0]).toMatchObject({ kind: 'document', text: '[Page 1]\nHello PDF', pages: 1 });

    const blank = PDF_SOURCE.replace('(Hello PDF) Tj', '() Tj      ');
    const scan = await upload('scan.pdf', `data:application/pdf;base64,${Buffer.from(blank).toString('base64')}`);
    expect(scan.body).toMatchObject({ status: 'ready', summary: expect.stringContaining('No text could be read') });
  });

  test('a note that fails leaves a picture marked failed; a document falls back to its opening lines', async () => {
    t.describer.fail = true;
    try {
      const pic = await upload('x.png', PNG);
      expect((await c.get(`/api/v1/ai/attachments/${pic.body.id}/info`)).body).toMatchObject({ status: 'failed', summary: null });
      const doc = await upload('notes.txt', asText('Risk 1% per trade. Only London session.'));
      expect((await c.get(`/api/v1/ai/attachments/${doc.body.id}/info`)).body).toMatchObject({ status: 'ready', summary: 'Starts with: Risk 1% per trade. Only London session.' });
    } finally {
      t.describer.fail = false;
    }
  });

  test('rejects files it cannot read', async () => {
    expect((await upload('page.html', asText('<html>', 'text/html'))).status).toBe(400);
    expect((await upload('chart.png', asText('not a picture', 'image/png'))).status).toBe(400);
    expect((await c.post('/api/v1/ai/attachments', { name: 'x.png', data: 'https://example.com/x.png' })).status).toBe(400);
    const broken = await upload('broken.pdf', asText('%PDF-1.4 nothing else', 'application/pdf'));
    expect(broken.status).toBe(400);
    expect(broken.body.error).toContain('could not be opened');
  });
});

describe('files in a conversation', () => {
  test('files alone are a question: pictures go with it, document text inside it, and the prompt says so', async () => {
    const pic = (await upload('chart.png', PNG)).body;
    const pdf = (await upload('plan.pdf', PDF)).body;
    const id = await newConversation();
    t.model.script([text('Your chart shows an uptrend; your plan says hello.'), done()]);
    const res = await ask(id, '  ', { attachments: [pic.id, pdf.id] });
    expect(res.status).toBe(201);
    expect(res.body.userMessage).toMatchObject({ content: 'Explain this.', metadata: { attachments: [
      { id: pic.id, fileName: 'chart.png', kind: 'image', contentType: 'image/png', pages: null },
      { id: pdf.id, fileName: 'plan.pdf', kind: 'document', contentType: 'application/pdf', pages: 1 },
    ] } });
    const sent = lastUser(0);
    expect(sent.images).toEqual([PNG]);
    expect(sent.content).toStartWith('Explain this.\n\n<<<document "plan.pdf" (PDF, 1 page, id ');
    expect(sent.content).toContain('Hello PDF');
    expect(system(0)).toContain(`With this message they attached: "chart.png" (picture, id ${pic.id}), "plan.pdf" (PDF, 1 page, id ${pdf.id}).`);
    expect(system(0)).toContain('## Files and pictures');
    expect(t.model.requests[0]!.tools!.map(x => x.name)).toEqual(expect.arrayContaining(['search_uploads', 'view_pictures', 'read_upload', 'search_journal']));
    expect((await c.get(`/api/v1/ai/attachments/${pic.id}/info`)).body.sent).toBe(true);

    // Later turns get the notes, not the files again.
    t.model.script([text('Yes.'), done()]);
    await ask(id, 'And the stop?');
    const history = t.model.requests[0]!.messages.filter(m => m.role === 'user');
    expect(history.some(m => (m as any).images)).toBe(false);
    expect((history[0] as any).content).toBe(`Explain this.\n[Attached: "chart.png" (picture, id ${pic.id}): A note about chart.png.; "plan.pdf" (PDF, 1 page, id ${pdf.id}): A note about plan.pdf.]`);
    // And every chat lists what was uploaded before.
    t.model.script([text('Hi.'), done()]);
    await ask(await newConversation(), 'hello');
    expect(system(0)).toContain(`- Files they uploaded before, newest first`);
    expect(system(0)).toContain(`  - [${pic.id}] "chart.png" (picture, `);
  });

  test("a file is the sender's own and goes to one chat; other people's and unknown ids are refused", async () => {
    const pic = (await upload('one.png', PNG)).body;
    const first = await newConversation();
    t.model.script([text('OK.'), done()]);
    expect((await ask(first, 'look', { attachments: [pic.id] })).status).toBe(201);
    const other = await newConversation();
    expect((await ask(other, 'look again', { attachments: [pic.id] })).status).toBe(404);
    expect((await ask(other, 'x', { attachments: ['00000000-0000-4000-8000-000000000000'] })).status).toBe(404);
    const stranger = (await activeUser(t)).c;
    const theirs = await newConversation(stranger);
    expect((await ask(theirs, 'mine?', { attachments: [pic.id] }, stranger)).status).toBe(404);
    expect((await ask(other, '', {})).status).toBe(400);
    expect((await ask(other, 'too many', { attachments: Array.from({ length: 6 }, () => pic.id) })).status).toBe(400);
  });

  test('an edited question keeps its files', async () => {
    const pic = (await upload('edit.png', PNG)).body;
    const id = await newConversation();
    t.model.script([text('First.'), done()]);
    const asked = (await ask(id, 'What is this?', { attachments: [pic.id] })).body.userMessage;
    t.model.script([text('Second.'), done()]);
    const again = await ask(id, 'What pattern is this?', { replaceFrom: asked.id });
    expect(again.status).toBe(201);
    expect(lastUser(0).images).toEqual([PNG]);
    expect(again.body.userMessage.metadata.attachments.map((a: any) => a.id)).toEqual([pic.id]);
  });

  test('a model that refuses pictures answers from the notes, and is told why', async () => {
    const pic = (await upload('refused.jpg', JPEG)).body;
    const id = await newConversation();
    t.model.script(new AiProviderError('AI_PROVIDER_ERROR', 'image input not supported', false), [text('From the name only.'), done()]);
    const res = await ask(id, 'What is this?', { attachments: [pic.id] });
    expect(res.status).toBe(201);
    expect(lastUser(0).images).toHaveLength(1);
    expect(lastUser(1).images).toBeUndefined();
    expect(lastUser(1).content).toContain('could not be shown to you');
  });
});

describe('looking back', () => {
  test('search_uploads finds earlier files by their text; read_upload reads a document', async () => {
    const pdf = (await upload('strategy notes.pdf', PDF)).body;
    const id = await newConversation();
    t.model.script([text('Got it.'), done()]);
    await ask(id, 'keep this', { attachments: [pdf.id] });
    t.model.script(
      [call('search_uploads', { query: 'hello pdf' }), done()],
      req => {
        const result = JSON.parse((req.messages.at(-1) as any).content);
        expect(result.files.map((f: any) => f.id)).toContain(pdf.id);
        expect(result.files.find((f: any) => f.id === pdf.id)).toMatchObject({ name: 'strategy notes.pdf', type: 'PDF, 1 page', match: '[Page 1] Hello PDF' });
        return [call('read_upload', { id: pdf.id }), done()];
      },
      req => {
        expect(JSON.parse((req.messages.at(-1) as any).content)).toMatchObject({ text: '[Page 1]\nHello PDF', totalCharacters: 18 });
        return [text('It says hello.'), done()];
      },
    );
    expect((await ask(await newConversation(), 'What did my earlier PDF say?')).body.assistantMessage.content).toBe('It says hello.');
  });

  test("search_uploads leaves out the files of the question it is answering", async () => {
    const before = (await upload('older.png', PNG)).body;
    t.model.script([text('OK.'), done()]);
    await ask(await newConversation(), 'keep', { attachments: [before.id] });
    const now = (await upload('newer.png', PNG)).body;
    t.model.script(
      [call('search_uploads', { kind: 'image', limit: 20 }), done()],
      req => {
        const ids = JSON.parse((req.messages.at(-1) as any).content).files.map((f: any) => f.id);
        expect(ids).toContain(before.id);
        expect(ids).not.toContain(now.id);
        return [text('Compared.'), done()];
      },
    );
    expect((await ask(await newConversation(), 'compare with my earlier chart', { attachments: [now.id] })).status).toBe(201);
  });

  test('journal rows come as text with screenshot ids, and view_pictures shows those and earlier uploads', async () => {
    const journal = (await c.post('/api/v1/journals', { title: 'Live trades' })).body.journal;
    const entry = (await c.post(`/api/v1/journals/${journal.id}/entries`, { values: { sr: '7', result: 'sl', theory: 'EURUSD London breakout' } })).body.entry;
    const shot = (await c.post(`/api/v1/journals/${journal.id}/images`, { image: PNG, entryId: entry.id })).body.id;
    await c.patch(`/api/v1/journals/${journal.id}/entries/${entry.id}`, { values: { trade: [shot] } });
    const pic = (await upload('new setup.png', PNG)).body;
    const id = await newConversation();

    t.model.script(
      [call('search_journal', { query: 'breakout' }), done()],
      req => {
        const result = JSON.parse((req.messages.at(-1) as any).content);
        expect(result.rows).toEqual([expect.objectContaining({ journal: 'Live trades', rowId: entry.id, screenshots: [shot], cells: expect.objectContaining({ 'SR No.': '7', Result: 'SL', 'Trade Theory': 'EURUSD London breakout' }) })]);
        return [call('view_pictures', { ids: [pic.id, shot] }), done()];
      },
      req => {
        const note = req.messages.at(-1) as any;
        expect(note).toMatchObject({ role: 'user', images: [PNG, PNG] });
        expect(note.content).toContain('The pictures you asked to see');
        expect(JSON.parse((req.messages.at(-2) as any).content).shown).toEqual([
          { id: pic.id, source: 'upload', name: 'new setup.png', note: 'A note about new setup.png.' },
          { id: shot, source: 'journal screenshot' },
        ]);
        return [text('Same breakout as trade 7, which hit its stop.'), done()];
      },
    );
    const res = await ask(id, 'Compare this with my journal', { attachments: [pic.id] });
    expect(res.body.assistantMessage.content).toBe('Same breakout as trade 7, which hit its stop.');
  });
});

describe('memory and clean-up', () => {
  test('a note goes to memory once, when its file is first sent; files never sent go after a day', async () => {
    const observed: string[] = [];
    const describer = new FakeDescriber();
    describer.notes = ['A EURUSD 1h chart in an uptrend.', 'Contains card number 4111 1111 1111 1111.'];
    const repository = new DrizzleAttachmentRepository(t.appDb);
    const service = new AttachmentService({ repository, describer, readPdf: pdfText, observe: async (_u, content) => { observed.push(content); }, clock: t.clock });
    const user = (await activeUser(t)).user;
    const conversation = (await t.ai.conversations.create(user.id)).id;
    const message = (await t.ai.assistant['deps'].conversations.addMessage({ conversationId: conversation, role: 'USER', content: 'x' })).id;

    const chart = await service.upload(user.id, { fileName: 'chart.png', bytes: PNG_BYTES });
    const card = await service.upload(user.id, { fileName: 'card.png', bytes: PNG_BYTES });
    await service.markSent(user.id, [chart.id, card.id], conversation, message);
    await service.idle();
    expect(observed).toEqual(['I shared "chart.png" with my trading assistant. It shows: A EURUSD 1h chart in an uptrend.']);
    await service.markSent(user.id, [chart.id], conversation, message);
    await service.idle();
    expect(observed).toHaveLength(1);

    const unsent = await service.upload(user.id, { fileName: 'later.png', bytes: PNG_BYTES });
    t.clock.advance(ATTACHMENT_LIMITS.unsentMs / 1000 + 60);
    await service.upload(user.id, { fileName: 'next.png', bytes: PNG_BYTES });
    await service.idle();
    const left = (await t.appDb.select({ id: aiAttachments.id }).from(aiAttachments).where(eq(aiAttachments.userId, user.id))).map(r => r.id);
    expect(left).toContain(chart.id);
    expect(left).not.toContain(unsent.id);
  });
});
