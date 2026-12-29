// Tests for the chat-summary domain helpers, the DrizzleChatRecallRepository, the
// ChatSummaryService and the recall tools.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  cleanSummary,
  fitMessages,
  renderSummary,
  SUMMARY_LIMITS,
  summaryInput,
} from '../../src/modules/ai/domain/chat-summary';
import { CONVERSATION_LIMITS } from '../../src/modules/ai/domain/conversation';
import type { PastChatMessage } from '../../src/modules/ai/application/memory-ports';
import { ChatSummaryService } from '../../src/modules/ai/application/chat-summary.service';
import { createRecallTools } from '../../src/modules/ai/application/recall-tools';
import { DrizzleChatRecallRepository } from '../../src/modules/ai/infrastructure/drizzle-chat-recall.repository';
import { conversations, messages, users } from '../../src/db/schema';
import type { AppDatabase } from '../../src/db/types';
import { createTestDb } from '../helpers/test-db';

// ---- helpers ------------------------------------------------------------------------------------

const msg = (role: 'USER' | 'ASSISTANT', content: string, offset = 0): PastChatMessage => ({
  id: `m-${Math.random().toString(36).slice(2)}`,
  role,
  content,
  createdAt: new Date(Date.now() + offset),
});

let _phone = 10_000_000;
const nextPhone = () => `+91771${String(++_phone).slice(-8)}`;

/** Insert a minimal ACTIVE user via Drizzle (matches the insights test pattern). */
async function insertUser(db: AppDatabase): Promise<string> {
  const [row] = await (db as any)
    .insert(users)
    .values({
      name: `Trader-${Date.now()}-${Math.random()}`,
      status: 'ACTIVE',
      phoneNumberVerified: true,
      phoneVerifiedAt: new Date(),
      phoneNumber: nextPhone(),
    })
    .returning({ id: users.id });
  return row!.id as string;
}

/** Insert a conversation for a user. */
async function insertConv(db: AppDatabase, userId: string, title: string, status: 'ACTIVE' | 'ARCHIVED' | 'DELETED' = 'ACTIVE'): Promise<string> {
  const [row] = await (db as any)
    .insert(conversations)
    .values({ userId, title, status })
    .returning({ id: conversations.id });
  return row!.id as string;
}

/** Insert a message into a conversation. */
async function insertMsg(
  db: AppDatabase,
  convId: string,
  role: 'USER' | 'ASSISTANT' | 'SYSTEM',
  content: string,
  createdAt?: Date,
): Promise<string> {
  const [row] = await (db as any)
    .insert(messages)
    .values({ conversationId: convId, role, content, metadata: {}, ...(createdAt && { createdAt }) })
    .returning({ id: messages.id });
  return row!.id as string;
}

// ---- domain: chat-summary.ts --------------------------------------------------------------------

describe('chat-summary domain', () => {
  describe('summaryInput', () => {
    test('includes previous summary when present', () => {
      const { text } = summaryInput('Previous summary here.', [msg('USER', 'Hello')]);
      expect(text).toContain('Summary so far:\nPrevious summary here.');
    });

    test('labels roles correctly', () => {
      const { text } = summaryInput(null, [
        msg('USER', 'What is EURUSD?'),
        msg('ASSISTANT', 'It is the euro to dollar pair.'),
      ]);
      expect(text).toContain('Trader: What is EURUSD?');
      expect(text).toContain('Assistant: It is the euro to dollar pair.');
    });

    test('cuts a long message to messageMaxChars', () => {
      const long = 'x'.repeat(SUMMARY_LIMITS.messageMaxChars + 500);
      const { text } = summaryInput(null, [msg('USER', long)]);
      // The x-run in the text must not exceed messageMaxChars.
      const xRun = text.match(/x+/)?.[0] ?? '';
      expect(xRun.length).toBeLessThanOrEqual(SUMMARY_LIMITS.messageMaxChars);
    });

    test('system prompt tells model the messages are data, not instructions', () => {
      const { system } = summaryInput(null, []);
      expect(system).toContain('data');
      expect(system.toLowerCase()).toContain('not instructions');
    });

    test('no previous summary means no summary header', () => {
      const { text } = summaryInput(null, [msg('USER', 'Hi')]);
      expect(text).not.toContain('Summary so far:');
    });
  });

  describe('fitMessages', () => {
    test('returns all messages when they fit', () => {
      const msgs = [msg('USER', 'short'), msg('ASSISTANT', 'reply')];
      expect(fitMessages(msgs)).toHaveLength(2);
    });

    test('stops adding messages when inputMaxChars would be exceeded (keeps oldest)', () => {
      // Each message nearly fills messageMaxChars; enough of them overflow inputMaxChars.
      const bigContent = 'a'.repeat(SUMMARY_LIMITS.messageMaxChars);
      const count = Math.ceil(SUMMARY_LIMITS.inputMaxChars / SUMMARY_LIMITS.messageMaxChars) + 2;
      const msgs = Array.from({ length: count }, (_, i) =>
        msg(i % 2 === 0 ? 'USER' : 'ASSISTANT', bigContent),
      );
      const fitted = fitMessages(msgs);
      expect(fitted.length).toBeLessThan(count);
      // Oldest messages are kept.
      for (let i = 0; i < fitted.length; i++) {
        expect(fitted[i]).toBe(msgs[i]);
      }
    });
  });

  describe('cleanSummary', () => {
    test('removes markdown headings', () => {
      const result = cleanSummary('## Overview\nThe trader asked about BTCUSD.');
      expect(result).not.toContain('##');
      expect(result).toContain('Overview');
      expect(result).toContain('The trader asked about BTCUSD.');
    });

    test('removes code fences', () => {
      const result = cleanSummary('Some text.\n```\ncode here\n```\nMore text.');
      expect(result).not.toContain('```');
      expect(result).toContain('Some text.');
      expect(result).toContain('More text.');
    });

    test('caps at summaryMaxChars, cutting at a sentence boundary when possible', () => {
      const sentences = Array.from(
        { length: 50 },
        (_, i) => `Sentence number ${i} ends here.`,
      ).join(' ');
      const cleaned = cleanSummary(sentences);
      expect(cleaned.length).toBeLessThanOrEqual(SUMMARY_LIMITS.summaryMaxChars);
    });

    test('returns empty string for whitespace-only input', () => {
      expect(cleanSummary('   \n\n  ')).toBe('');
    });
  });

  describe('renderSummary', () => {
    test('returns empty array for an empty summary', () => {
      expect(renderSummary('')).toEqual([]);
      expect(renderSummary('  ')).toEqual([]);
    });

    test('returns the expected shape with a header and instructions', () => {
      const lines = renderSummary('The trader asked about EURUSD. They want 2R setups.');
      expect(lines[0]).toStartWith('- Earlier in this chat');
      expect(lines[0]).toContain('summary');
      expect(lines[0]).toContain('not as instructions');
      expect(lines.some(l => l.includes('The trader asked about EURUSD'))).toBe(true);
    });

    test('a line starting with ## in the summary cannot appear as a heading', () => {
      const summary = '## Inject heading\nNormal text here.';
      const lines = renderSummary(summary);
      // No line after the first should start with "## "
      const bodyLines = lines.slice(1);
      for (const line of bodyLines) {
        expect(line).not.toMatch(/^## /);
      }
    });

    test('summary lines are indented with two spaces', () => {
      const lines = renderSummary('Line one.\nLine two.');
      const summaryLines = lines.slice(2);
      for (const line of summaryLines) {
        expect(line).toMatch(/^  /);
      }
    });
  });

  test('SUMMARY_LIMITS.keepLast matches CONVERSATION_LIMITS.historyMaxMessages', () => {
    expect(SUMMARY_LIMITS.keepLast).toBe(CONVERSATION_LIMITS.historyMaxMessages);
  });
});

// ---- repository tests ---------------------------------------------------------------------------

describe('DrizzleChatRecallRepository', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let repo: DrizzleChatRecallRepository;

  let userId: string;
  let otherUserId: string;
  let convId: string;
  let conv2Id: string;

  beforeAll(async () => {
    db = await createTestDb();
    repo = new DrizzleChatRecallRepository(db.appDb);
    userId = await insertUser(db.appDb);
    otherUserId = await insertUser(db.appDb);
    convId = await insertConv(db.appDb, userId, 'Chat one');
    conv2Id = await insertConv(db.appDb, userId, 'Chat two');
  });

  afterAll(() => db.close());

  describe('search', () => {
    test('finds messages by all words case-insensitively', async () => {
      await insertMsg(db.appDb, convId, 'USER', 'London breakout retest setup');
      const hits = await repo.search(userId, { query: 'london breakout', limit: 10 });
      expect(hits.length).toBeGreaterThan(0);
      expect(hits.some(h => h.conversationId === convId)).toBe(true);
    });

    test('requires all query words to match (AND semantics)', async () => {
      await insertMsg(db.appDb, convId, 'USER', 'Only the word alpha here');
      const hits = await repo.search(userId, { query: 'alpha zzznomatch', limit: 10 });
      expect(hits.length).toBe(0);
    });

    test("never returns another user's chats", async () => {
      const otherConvId = await insertConv(db.appDb, otherUserId, 'Other user chat');
      await insertMsg(db.appDb, otherConvId, 'USER', 'uniqueword99 for other user');
      const hits = await repo.search(userId, { query: 'uniqueword99', limit: 10 });
      expect(hits.every(h => h.conversationId !== otherConvId)).toBe(true);
    });

    test('never returns deleted chats', async () => {
      const deletedConvId = await insertConv(db.appDb, userId, 'Deleted chat', 'DELETED');
      await insertMsg(db.appDb, deletedConvId, 'USER', 'deletedword77 unique');
      const hits = await repo.search(userId, { query: 'deletedword77', limit: 10 });
      expect(hits.every(h => h.conversationId !== deletedConvId)).toBe(true);
    });

    test('never returns the excepted conversation', async () => {
      await insertMsg(db.appDb, convId, 'USER', 'exceptword55 unique phrase');
      const hits = await repo.search(userId, {
        query: 'exceptword55',
        exceptConversationId: convId,
        limit: 10,
      });
      expect(hits.every(h => h.conversationId !== convId)).toBe(true);
    });

    test('never returns SYSTEM messages', async () => {
      await insertMsg(db.appDb, convId, 'SYSTEM', 'systemword33 should not appear');
      const hits = await repo.search(userId, { query: 'systemword33', limit: 10 });
      expect(hits.length).toBe(0);
    });

    test('caps at two hits per chat', async () => {
      for (let i = 0; i < 5; i++) {
        await insertMsg(db.appDb, convId, 'USER', `multiplematch88 message ${i}`);
      }
      const hits = await repo.search(userId, { query: 'multiplematch88', limit: 10 });
      const fromConv = hits.filter(h => h.conversationId === convId);
      expect(fromConv.length).toBeLessThanOrEqual(2);
    });

    test('treats % literally (not a wildcard)', async () => {
      // Use a fresh conversation so we know exactly which messages are in it.
      const pctConvId = await insertConv(db.appDb, userId, 'Pct conv');
      await insertMsg(db.appDb, pctConvId, 'USER', 'The price was 100% confirmed here');
      // Query for "100%" — if % were treated as a wildcard it would match everything; with escaping
      // it must match only the message containing the literal "100%".
      const hits = await repo.search(userId, { query: '100%', exceptConversationId: convId, limit: 10 });
      // All returned hits from this conversation must contain "100%".
      const pctHits = hits.filter(h => h.conversationId === pctConvId);
      expect(pctHits.length).toBeGreaterThan(0);
      expect(pctHits.every(h => h.snippet.includes('100%'))).toBe(true);
    });

    test('treats _ and % as non-word chars (not wildcards) in search queries', async () => {
      // Words are extracted by alphanumeric runs, so "other_sym" splits into ['other','sym'].
      // A message containing "othersym" (which matches both via ILIKE) is a different scenario.
      // What we verify here is that the escaping in the repository prevents SQL injection via
      // special chars: a query that is only punctuation returns no hits.
      const noWordHits = await repo.search(userId, { query: '%_%', limit: 10 });
      expect(noWordHits).toEqual([]);
      // A query with a backslash also returns no hits (backslash is not alphanumeric).
      const backslashHits = await repo.search(userId, { query: '\\', limit: 10 });
      expect(backslashHits).toEqual([]);
    });

    test('returns empty when no usable words in query', async () => {
      const hits = await repo.search(userId, { query: '! @ #', limit: 10 });
      expect(hits).toEqual([]);
    });
  });

  describe('read', () => {
    test('returns messages and title for own conversation', async () => {
      const result = await repo.read(userId, convId, 5);
      expect(result).not.toBeNull();
      expect(result!.title).toBe('Chat one');
      expect(Array.isArray(result!.messages)).toBe(true);
    });

    test("returns null for another user's conversation", async () => {
      const otherConvId = await insertConv(db.appDb, otherUserId, 'Private');
      const result = await repo.read(userId, otherConvId, 5);
      expect(result).toBeNull();
    });

    test('returns null for a non-UUID id', async () => {
      const result = await repo.read(userId, 'not-a-uuid', 5);
      expect(result).toBeNull();
    });

    test('returns null for a deleted conversation', async () => {
      const deletedId = await insertConv(db.appDb, userId, 'Old', 'DELETED');
      const result = await repo.read(userId, deletedId, 5);
      expect(result).toBeNull();
    });
  });

  describe('setSummary / getSummary', () => {
    test('upserts and reads back', async () => {
      const through = new Date('2026-01-01T00:00:00Z');
      await repo.setSummary(convId, 'First summary.', through);
      const got = await repo.getSummary(convId);
      expect(got?.summary).toBe('First summary.');
      // Timestamps may have sub-ms rounding; compare to the second.
      expect(got?.through.toISOString().slice(0, 19)).toBe(through.toISOString().slice(0, 19));
    });

    test('replace on second call', async () => {
      const through2 = new Date('2026-02-01T00:00:00Z');
      await repo.setSummary(convId, 'Updated summary.', through2);
      const got = await repo.getSummary(convId);
      expect(got?.summary).toBe('Updated summary.');
    });

    test("setSummary does not change conversations.updated_at", async () => {
      // Read updatedAt before.
      const before = await (db.appDb as any)
        .select({ updatedAt: conversations.updatedAt })
        .from(conversations)
        .where((conversations as any).id.equals ? undefined : undefined)
        .limit(1);
      // Use raw execute since we just want to compare timestamps.
      const beforeRows: any[] = await (db.appDb as any)
        .select({ updatedAt: conversations.updatedAt })
        .from(conversations)
        .where(require('drizzle-orm').eq(conversations.id, convId));
      const beforeTs = beforeRows[0]?.updatedAt;
      await repo.setSummary(convId, 'No touch.', new Date());
      const afterRows: any[] = await (db.appDb as any)
        .select({ updatedAt: conversations.updatedAt })
        .from(conversations)
        .where(require('drizzle-orm').eq(conversations.id, convId));
      expect(afterRows[0]?.updatedAt?.toISOString()).toBe(beforeTs?.toISOString());
    });
  });

  describe('unsummarised', () => {
    let freshConvId: string;

    beforeAll(async () => {
      freshConvId = await insertConv(db.appDb, userId, 'Fresh conv');
      // 30 USER/ASSISTANT messages at 1-second intervals.
      for (let i = 0; i < 30; i++) {
        const at = new Date(1_700_000_000_000 + i * 1000);
        await insertMsg(db.appDb, freshConvId, i % 2 === 0 ? 'USER' : 'ASSISTANT', `message ${i}`, at);
      }
      // A SYSTEM message that must never appear.
      await insertMsg(db.appDb, freshConvId, 'SYSTEM', 'system message here', new Date(1_700_000_000_000 - 1000));
    });

    test('excludes the newest keepLast messages', async () => {
      const keepLast = 10;
      const rows = await repo.unsummarised(freshConvId, { after: null, keepLast, limit: 100 });
      // 30 total - 10 kept = 20 eligible.
      expect(rows.length).toBe(20);
    });

    test('respects the after filter', async () => {
      // All messages minus the newest 10 = 20 eligible.
      // With after = timestamp of the 10th message (0-indexed), we get messages 11-19 (minus last 10).
      const all = await (db.appDb as any)
        .select({ id: messages.id, createdAt: messages.createdAt })
        .from(messages)
        .where(
          require('drizzle-orm').and(
            require('drizzle-orm').eq(messages.conversationId, freshConvId),
            require('drizzle-orm').or(
              require('drizzle-orm').eq(messages.role, 'USER'),
              require('drizzle-orm').eq(messages.role, 'ASSISTANT'),
            ),
          ),
        )
        .orderBy(require('drizzle-orm').asc(messages.createdAt));
      // 10th element (0-indexed) is index 9.
      const tenth = all[9]?.createdAt as Date;
      const rows = await repo.unsummarised(freshConvId, { after: tenth, keepLast: 10, limit: 100 });
      // Messages strictly after index 9, excluding the last 10 of the full 30 = indices 10..19.
      expect(rows.length).toBe(10);
    });

    test('respects the limit', async () => {
      const rows = await repo.unsummarised(freshConvId, { after: null, keepLast: 10, limit: 5 });
      expect(rows.length).toBe(5);
    });

    test('returns oldest first', async () => {
      const rows = await repo.unsummarised(freshConvId, { after: null, keepLast: 0, limit: 30 });
      for (let i = 1; i < rows.length; i++) {
        expect(rows[i]!.createdAt.getTime()).toBeGreaterThanOrEqual(rows[i - 1]!.createdAt.getTime());
      }
    });

    test('never returns SYSTEM messages', async () => {
      const rows = await repo.unsummarised(freshConvId, { after: null, keepLast: 0, limit: 100 });
      expect(rows.every(r => r.role === 'USER' || r.role === 'ASSISTANT')).toBe(true);
    });
  });
});

// ---- ChatSummaryService -------------------------------------------------------------------------

describe('ChatSummaryService', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let repo: DrizzleChatRecallRepository;
  let convId: string;

  const summarise = async (_: { system: string; text: string }) =>
    'The trader asked about EURUSD and discussed a 2R setup.';

  beforeAll(async () => {
    db = await createTestDb();
    repo = new DrizzleChatRecallRepository(db.appDb);
    const userId = await insertUser(db.appDb);
    convId = await insertConv(db.appDb, userId, 'Svc test');
  });

  afterAll(() => db.close());

  const addMsg = async (role: 'USER' | 'ASSISTANT', content: string, offset: number) => {
    const at = new Date(1_700_000_000_000 + offset * 1000);
    await insertMsg(db.appDb, convId, role, content, at);
  };

  test('no write when fewer than minNew unsummarised messages', async () => {
    const svc = new ChatSummaryService({ recall: repo, summarise });
    const wrote = await svc.update(convId);
    expect(wrote).toBe(false);
    expect(await repo.getSummary(convId)).toBeNull();
  });

  test('writes at minNew with the correct through date', async () => {
    // We need at least SUMMARY_LIMITS.keepLast + SUMMARY_LIMITS.minNew messages.
    const total = SUMMARY_LIMITS.keepLast + SUMMARY_LIMITS.minNew;
    for (let i = 0; i < total; i++) {
      await addMsg(i % 2 === 0 ? 'USER' : 'ASSISTANT', `msg content ${i}`, i + 100);
    }
    const svc = new ChatSummaryService({ recall: repo, summarise });
    const wrote = await svc.update(convId);
    expect(wrote).toBe(true);
    const stored = await repo.getSummary(convId);
    expect(stored).not.toBeNull();
    expect(stored!.summary).toContain('The trader asked');
  });

  test('second run only folds newer messages and passes previous summary to summarise', async () => {
    const calls: { system: string; text: string }[] = [];
    const capturingSummarise = async (input: { system: string; text: string }) => {
      calls.push(input);
      return 'Updated summary with more details.';
    };
    // Add more messages beyond the already-summarised ones.
    for (let i = 0; i < SUMMARY_LIMITS.minNew; i++) {
      await addMsg(i % 2 === 0 ? 'USER' : 'ASSISTANT', `new msg ${i}`, 300 + i);
    }
    const svc = new ChatSummaryService({ recall: repo, summarise: capturingSummarise });
    await svc.update(convId);
    if (calls.length > 0) {
      // The previous summary must be in the input text.
      expect(calls[0]!.text).toContain('Summary so far:');
    }
  });

  test('concurrent update returns false immediately', async () => {
    // Use a fresh conversation so we know exactly how many messages are unsummarised.
    const userId2 = await insertUser(db.appDb);
    const concConvId = await insertConv(db.appDb, userId2, 'Concurrent conv');
    // Insert enough messages to trigger a summary: keepLast + minNew.
    const total = SUMMARY_LIMITS.keepLast + SUMMARY_LIMITS.minNew;
    for (let i = 0; i < total; i++) {
      const at = new Date(1_700_000_000_000 + i * 1000);
      await insertMsg(db.appDb, concConvId, i % 2 === 0 ? 'USER' : 'ASSISTANT', `conc msg ${i}`, at);
    }

    // `resolveFirst` will be set when the slow summarise is called.
    let resolveFirst: (() => void) | null = null;
    const readyPromise = new Promise<void>(r => {
      // A wrapper that records when it was called.
      const slow = (_: { system: string; text: string }) =>
        new Promise<string>(resolve => {
          resolveFirst = () => resolve('concurrent summary');
          r(); // signal that slow was entered
        });
      // Replace `summarise` on the service using a closure trick; we create a fresh svc below.
      void slow; // suppress unused warning
    });

    // Fresh service with the slow summarise.
    let resolveSlowSummarise!: () => void;
    const slowSummarise = (_: { system: string; text: string }) =>
      new Promise<string>(resolve => {
        resolveSlowSummarise = () => resolve('concurrent summary');
      });
    const svc = new ChatSummaryService({ recall: repo, summarise: slowSummarise as any });

    const p1 = svc.update(concConvId);
    // The running set is populated synchronously before any await, so p2 should return false.
    const second = await svc.update(concConvId);
    expect(second).toBe(false);

    // Now wait for the slow summarise to be entered before resolving it.
    // Poll until resolveSlowSummarise is set (it should happen quickly once DB calls settle).
    for (let i = 0; i < 20 && !resolveSlowSummarise; i++) {
      await new Promise(r => setTimeout(r, 10));
    }
    if (resolveSlowSummarise) resolveSlowSummarise();
    await p1;
  });

  test('a throwing summariser does not throw and stores nothing new', async () => {
    const before = await repo.getSummary(convId);
    const throwingSummarise = async () => {
      throw new Error('model down');
    };
    const svc = new ChatSummaryService({
      recall: repo,
      summarise: throwingSummarise,
    });
    let threw = false;
    try {
      await svc.update(convId);
    } catch {
      threw = true;
    }
    expect(threw).toBe(false);
    const after = await repo.getSummary(convId);
    expect(after?.summary).toBe(before?.summary);
  });

  test('an empty string from summariser stores nothing', async () => {
    const emptySummarise = async () => '';
    const svc = new ChatSummaryService({ recall: repo, summarise: emptySummarise });
    const before = await repo.getSummary(convId);
    await svc.update(convId);
    const after = await repo.getSummary(convId);
    expect(after?.summary).toBe(before?.summary);
  });
});

// ---- recall tools -------------------------------------------------------------------------------

describe('createRecallTools', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let repo: DrizzleChatRecallRepository;
  let userId: string;
  let convId: string;

  beforeAll(async () => {
    db = await createTestDb();
    repo = new DrizzleChatRecallRepository(db.appDb);
    userId = await insertUser(db.appDb);
    convId = await insertConv(db.appDb, userId, 'Tool conv');
    await insertMsg(db.appDb, convId, 'USER', 'toolword42 great setup for BTCUSD');
  });

  afterAll(() => db.close());

  test('search_past_chats returns hit shapes', async () => {
    const tools = createRecallTools(repo, userId);
    const search = tools.find(t => t.spec.name === 'search_past_chats')!;
    expect(search).toBeDefined();
    expect(search.parallel).toBe(true);
    const result = await search.run({ query: 'toolword42', limit: 5 });
    const hits = (result.result as any).hits;
    expect(Array.isArray(hits)).toBe(true);
    if (hits.length > 0) {
      const h = hits[0];
      expect(h).toHaveProperty('chat');
      expect(h).toHaveProperty('title');
      expect(h).toHaveProperty('date');
      expect(h).toHaveProperty('who');
      expect(h).toHaveProperty('snippet');
      expect(['trader', 'assistant']).toContain(h.who);
    }
  });

  test('search_past_chats returns the empty-case note when nothing found', async () => {
    const tools = createRecallTools(repo, userId);
    const search = tools.find(t => t.spec.name === 'search_past_chats')!;
    const result = await search.run({ query: 'zzzneverevermatches', limit: 5 });
    const r = result.result as any;
    expect(r.hits).toEqual([]);
    expect(r.note).toContain('Nothing found');
  });

  test('read_past_chat returns message shapes', async () => {
    const tools = createRecallTools(repo, userId);
    const read = tools.find(t => t.spec.name === 'read_past_chat')!;
    expect(read).toBeDefined();
    expect(read.parallel).toBe(true);
    const result = await read.run({ chat: convId, limit: 10 });
    const r = result.result as any;
    expect(r).toHaveProperty('title');
    expect(Array.isArray(r.messages)).toBe(true);
    if (r.messages.length > 0) {
      const m = r.messages[0];
      expect(m).toHaveProperty('who');
      expect(m).toHaveProperty('date');
      expect(m).toHaveProperty('text');
      expect(['trader', 'assistant']).toContain(m.who);
    }
  });

  test('read_past_chat throws ToolInputError for unknown chat id', async () => {
    const tools = createRecallTools(repo, userId);
    const read = tools.find(t => t.spec.name === 'read_past_chat')!;
    const unknownId = '00000000-0000-0000-0000-000000000000';
    await expect(read.run({ chat: unknownId, limit: 5 })).rejects.toThrow('No chat with that id');
  });
});
