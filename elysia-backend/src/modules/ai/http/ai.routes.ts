import { Elysia } from 'elysia';
import { z } from 'zod';
import { eventStream } from '../../../http/event-stream';
import { parseJson, validationError } from '../../../http/validation';
import { limitedRequestBody } from '../../../http/limited-body';
import { AttachmentError, type AttachmentService } from '../application/attachment.service';
import { ATTACHMENT_LIMITS, decodeDataUrl } from '../domain/attachments';
import type { UserGuard } from '../../identity';
import { AssistantError, REWORKS, type AssistantService, type TurnEvent } from '../application/assistant.service';
import type { ConversationService } from '../application/conversation.service';
import type { MorningDecodeService } from '../application/morning-decode.service';
import { AiProviderError } from '../application/errors';
import type { LessonRepository, MemoryRepository } from '../application/ports';
import { checkLesson, LESSON_KINDS, LESSON_LIMITS, type Lesson } from '../domain/lessons';
import { INSIGHT_LIMITS, INSIGHT_STATUSES, type Insight } from '../domain/insights';
import type { InsightService } from '../application/insight.service';
import { CONVERSATION_LIMITS } from '../domain/conversation';
import { APP_SCREENS, ASSISTANT_MODES } from '../domain/turn-context';
import { APP_PAGES, CHART_STYLES } from '../domain/blocks';
import { isTimeZone } from '../domain/indicator-readings';
import { TIMEFRAMES } from '../../market/domain/market-options';
import { AI_MODES } from '../domain/usage-policy';

/** An indicator as the chart labels it: "EMA(20)", "MACD(12, 26, 9)", "Volume". */
const CHART_INDICATOR_LABEL = /^[A-Za-z][A-Za-z ]{0,19}(\([0-9., ]{1,30}\))?$/;
/** Names the chart shows (indicator legends, plot titles, session names): one line, no quotes. */
const READING_NAME = /^[A-Za-z0-9 .,%+#/():·−-]{1,40}$/;
const price = z.number().finite();
const seconds = z.number().int().min(0).max(4_102_444_800);
const indicatorReading = z.strictObject({
  kind: z.string().regex(/^[a-z][a-z0-9_]{0,23}$/).optional(),
  name: z.string().regex(READING_NAME),
  overlay: z.boolean().optional(),
  values: z.array(z.strictObject({ name: z.string().regex(READING_NAME), recent: z.array(price.nullable()).min(1).max(8) })).max(10).optional(),
  levels: z.array(z.strictObject({ name: z.string().regex(READING_NAME), price })).max(12).optional(),
  boxes: z.array(z.strictObject({
    name: z.string().regex(READING_NAME), colour: z.string().regex(/^[a-z ]{1,20}$/).optional(), from: seconds, to: seconds,
    high: price, low: price, open: price.optional(), close: price.optional(), running: z.boolean().optional(),
  })).max(15).optional(),
  markers: z.array(z.strictObject({ kind: z.string().regex(/^[a-z ]{1,20}$/), time: seconds, price })).max(6).optional(),
  note: z.string().regex(READING_NAME).optional(),
});


const STATUS: Record<string, 400 | 404 | 409 | 429 | 502 | 503 | 504> = {
  VALIDATION_ERROR: 400, UNKNOWN_MODEL: 400, NOT_FOUND: 404, CONVERSATION_BUSY: 409, LIMIT_REACHED: 409,
  DAILY_TOKEN_LIMIT: 429, AI_RATE_LIMITED: 429,
  AI_NOT_CONFIGURED: 503, AI_PROVIDER_QUOTA: 503, AI_AUTH_ERROR: 503, AI_MODEL_UNAVAILABLE: 503,
  AI_TIMEOUT: 504, AI_PROVIDER_ERROR: 502,
};

function errorBody(error: unknown) {
  if (error instanceof AssistantError) return { error: error.message, code: error.code, ...error.details };
  if (error instanceof AttachmentError) return { error: error.message, code: error.code };
  if (error instanceof AiProviderError) return { error: error.message, code: error.code };
  return null;
}

const id = z.uuid();
/** A whole, positive page size, or undefined for the default (SQL LIMIT takes nothing else). */
const pageSize = (raw: string | undefined) => {
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) && n > 0 ? n : undefined;
};
/** `page`: the web app page whose chat this is, so each page keeps its own chats and history. */
const createBody = z.strictObject({ title: z.string().max(200).optional(), page: z.enum(APP_PAGES).optional() });
const updateBody = z.strictObject({ title: z.string().min(1).max(200).optional(), status: z.enum(['ACTIVE', 'ARCHIVED']).optional() })
  .refine(v => Object.keys(v).length > 0, 'Provide title or status.');
/** Text from the calendar and news feeds: one line, no quotes or backticks, so it stays data in the prompt. "<" and ">" stay: figures such as "<1.50%" use them. */
const CALENDAR_TEXT = /^[^\u0000-\u001f\u007f"`]+$/;
/** Where the user is in the app. Unknown screens are dropped rather than rejected, so older servers and newer apps stay compatible. */
const turnContext = z.strictObject({
  mode: z.enum(ASSISTANT_MODES).optional(),
  symbol: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9/._-]{1,29}$/).optional(),
  exchange: z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9_]{1,19}$/).optional(),
  from: z.enum(APP_SCREENS).optional().catch(undefined),
  /** The saved backtest open on the Backtest page. */
  backtestId: z.uuid().optional().catch(undefined),
  /** The chart on screen (Chart page): its timeframe, style, indicators and how many drawings it has. */
  timeframe: z.enum(TIMEFRAMES).optional().catch(undefined),
  chart: z.strictObject({
    style: z.enum(CHART_STYLES).optional(),
    indicators: z.array(z.string().regex(CHART_INDICATOR_LABEL)).max(10).optional(),
    drawings: z.number().int().min(0).max(1000).optional(),
    aiDrawings: z.number().int().min(0).max(1000).optional(),
    timeZone: z.string().max(40).refine(isTimeZone).optional().catch(undefined),
    // One bad reading is dropped on its own; the rest of the chart stays.
    readings: z.array(indicatorReading.optional().catch(undefined)).max(16)
      .transform((list) => list.filter((r): r is NonNullable<typeof r> => r !== undefined))
      .optional().catch(undefined),
  }).optional().catch(undefined),
  /** The paper account selected in the app. A bad id is an error, not dropped: orders must never land on another account. */
  paperAccountId: z.uuid().optional(),
  /** Voice chat: the reply will be read aloud, so the assistant keeps it short and speakable. */
  voice: z.boolean().optional().catch(undefined),
  /** Active tracking on the chart, with the range being watched once one is set. */
  tracking: z.strictObject({ low: z.number().positive().optional(), high: z.number().positive().optional() }).optional().catch(undefined),
  /** The trading terminal as the app shows it: panels, alerts, watchlist, layouts, drawings and the paper account. */
  terminal: z.strictObject({
    price: z.number().positive().finite().optional(),
    panels: z.array(z.string().regex(/^[A-Za-z0-9 &()·-]{1,40}$/)).max(8).optional(),
    charts: z.array(z.string().regex(/^[A-Z0-9]{2,30} [0-9a-zA-Z]{1,4}$/)).max(8).optional(),
    alerts: z.array(z.strictObject({ symbol: z.string().regex(/^[A-Z0-9]{2,30}$/), condition: z.enum(['above', 'below']), price: z.number().positive().finite(), active: z.boolean() })).max(12).optional(),
    watchlist: z.array(z.string().regex(/^[A-Z0-9]{2,30}$/)).max(20).optional(),
    layouts: z.array(z.string().min(1).max(40)).max(10).optional(),
    drawings: z.array(z.strictObject({
      tool: z.string().regex(/^[A-Za-z ]{1,30}$/), prices: z.array(z.number().positive().finite()).max(3), text: z.string().max(60).optional(), byAi: z.boolean().optional(),
    })).max(15).optional(),
    account: z.strictObject({
      equity: z.number().finite(),
      available: z.number().finite(),
      positions: z.array(z.strictObject({ symbol: z.string().regex(/^[A-Z0-9]{2,30}$/), quantity: z.number().positive().finite(), entry: z.number().positive().finite(), unrealized: z.number().finite().optional() })).max(8),
      orders: z.array(z.strictObject({ symbol: z.string().regex(/^[A-Z0-9]{2,30}$/), side: z.enum(['buy', 'sell']), type: z.enum(['market', 'limit', 'stop']), price: z.number().positive().finite().optional(), quantity: z.number().positive().finite() })).max(8),
    }).optional(),
  }).optional().catch(undefined),
  /** The economic release or earnings report the user clicked on the Calendar page. */
  calendarItem: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('economic'),
      event: z.string().trim().min(1).max(120).regex(CALENDAR_TEXT),
      currency: z.string().regex(/^[A-Z]{2,5}$/),
      impact: z.enum(['low', 'medium', 'high', 'holiday']).optional(),
      time: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/),
      allDay: z.boolean(),
      actual: z.string().trim().min(1).max(40).regex(CALENDAR_TEXT).optional(),
      forecast: z.string().trim().min(1).max(40).regex(CALENDAR_TEXT).optional(),
      previous: z.string().trim().min(1).max(40).regex(CALENDAR_TEXT).optional(),
    }),
    z.strictObject({
      kind: z.literal('earnings'),
      symbol: z.string().regex(/^[A-Z0-9][A-Z0-9.-]{0,19}$/),
      name: z.string().trim().min(1).max(120).regex(CALENDAR_TEXT).optional(),
      reportDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      fiscalEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      epsEstimate: z.number().finite().optional(),
      currency: z.string().regex(/^[A-Z]{3}$/).optional(),
    }),
  ]).optional().catch(undefined),
  /** The news headline the user picked (News page, or the Calendar's news for the day). */
  article: z.strictObject({
    title: z.string().trim().min(1).max(300).regex(CALENDAR_TEXT),
    summary: z.string().trim().min(1).max(600).regex(CALENDAR_TEXT).optional(),
    publisher: z.string().trim().min(1).max(80).regex(CALENDAR_TEXT),
    publishedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/),
    assets: z.array(z.string().regex(/^[A-Z0-9]{2,12}$/)).max(12).optional(),
    url: z.string().max(2000).regex(/^https?:\/\/[^\s"`<>]+$/).optional(),
  }).optional().catch(undefined),
  /** The replay of the backtest on screen: the moment it has reached and the account at that moment. */
  backtestReplay: z.strictObject({
    at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/),
    bar: z.number().int().min(1).max(1_000_000),
    bars: z.number().int().min(1).max(1_000_000),
    playing: z.boolean(),
    price: z.number().positive().finite(),
    equity: z.number().finite(),
    returnPercent: z.number().finite(),
    closedTrades: z.number().int().min(0).max(1_000_000),
    wins: z.number().int().min(0).max(1_000_000),
    position: z.enum(['LONG', 'SHORT']).optional(),
    entryPrice: z.number().positive().finite().optional(),
    unrealized: z.number().finite().optional(),
  }).optional().catch(undefined),
});
/** About 1.1 MB of image: the app sends a ~1280px JPEG of the chart, far smaller. */
const CHART_IMAGE_MAX_CHARS = 1_500_000;
const messageBody = z.strictObject({
  /** May be empty when files are attached. */
  content: z.string().max(CONVERSATION_LIMITS.messageMaxChars),
  model: z.string().max(60).optional(),
  /** Fast, Normal or Lite; `model` wins when both are sent. */
  mode: z.enum(AI_MODES).optional(),
  stream: z.boolean().default(true),
  context: turnContext.optional(),
  /** Answer again from this question of the user's: it and what follows are replaced (edit, regenerate). */
  replaceFrom: id.optional(),
  /** With replaceFrom: redo the answer shorter, in more detail or in simpler words. */
  rework: z.enum(REWORKS).optional(),
  /** A picture of the chart on the user's screen (Chart page), as a data: URL. */
  chartImage: z.string().max(CHART_IMAGE_MAX_CHARS).regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/, 'Send a JPEG, PNG or WebP data URL.').optional(),
  /** Files uploaded with POST /attachments, sent with this question. */
  attachments: z.array(id).max(ATTACHMENT_LIMITS.perMessage).optional(),
}).refine(v => v.content.trim().length > 0 || (v.attachments?.length ?? 0) > 0, { message: 'Write a message or attach a file.', path: ['content'] });
/** A file as a base64 data URL is about 4/3 of its bytes. */
const UPLOAD_BODY = Math.ceil(ATTACHMENT_LIMITS.pdfBytes * 1.37) + 8192;
const uploadBody = z.strictObject({ name: z.string().max(400).optional(), data: z.string().min(1).max(UPLOAD_BODY) });
const saveDraftBody = z.strictObject({ draftId: z.string().min(1).max(40) });
/** Text to read aloud: one reply, already stripped of markdown by the app. */
export const SPEECH_MAX_CHARS = 1500;
const speechBody = z.strictObject({ text: z.string().trim().min(1).max(SPEECH_MAX_CHARS) });
/** Spoken replies per user in a rolling window (in this process). */
export const SPEECH_LIMIT = { count: 200, windowMs: 10 * 60_000 } as const;

/** Reads assistant replies aloud. Absent when no text-to-speech provider is configured. */
export type SpeechSynthesizer = { speak(text: string, signal?: AbortSignal): Promise<{ bytes: Uint8Array; contentType: string }> };

/** Seconds of speech one recording may hold; the web app stops the microphone there. */
export const TRANSCRIBE_MAX_SECONDS = 60;
/** That much 16 kHz mono 16-bit WAV, as base64. */
export const TRANSCRIBE_MAX_CHARS = Math.ceil((TRANSCRIBE_MAX_SECONDS * 32_000 + 44) / 3) * 4;
const transcribeBody = z.strictObject({ audio: z.string().min(1).max(TRANSCRIBE_MAX_CHARS).regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Send a WAV file as base64.') });
/** Recordings per user in a rolling window (in this process); the free model's quota is shared by everyone. */
export const TRANSCRIBE_LIMIT = { count: 30, windowMs: 10 * 60_000 } as const;

/** Turns speech into text. Absent when no speech-to-text provider is configured. */
export type SpeechTranscriber = { transcribe(wavBase64: string, signal?: AbortSignal): Promise<string> };

export function aiRoutes(deps: {
  assistant: AssistantService;
  conversations: ConversationService;
  morningDecode: MorningDecodeService;
  memories: MemoryRepository;
  lessons: LessonRepository;
  /** Absent when the replay module is not wired in: the routes then answer with an empty list. */
  insights?: InsightService;
  attachments: AttachmentService;
  requireActiveUser: UserGuard;
  /** Voice chat: speaks a reply. Without it the app uses the browser's own voice. */
  speech?: SpeechSynthesizer;
  /** Voice typing: writes down what the user said. Without it the app shows no microphone. */
  transcriber?: SpeechTranscriber;
  now?: () => number;
}) {
  const { assistant, conversations, morningDecode } = deps;
  const now = deps.now ?? Date.now;
  const spoken = new Map<string, number[]>();
  const transcribed = new Map<string, number[]>();
  const routes = new Elysia({ prefix: '/api/v1/ai' })
    .resolve(({ request }) => deps.requireActiveUser(request));
  routes.onError(({ error, set }) => {
    const body = errorBody(error);
    if (body) { set.status = STATUS[body.code] ?? 500; return body; }
    return undefined;
  });
  const notFound = () => Response.json({ error: 'Conversation not found.', code: 'NOT_FOUND' }, { status: 404 });
  const param = (c: { params: Record<string, string | undefined> }, name: string) => { const v = c.params[name]; return v && id.safeParse(v).success ? v : null; };

  routes.get('/models', c => ({
    models: assistant.availableModels().map(m => ({ id: m.id, label: m.label, supportsTools: m.supportsTools })),
  }));
  routes.get('/usage', async c => (await assistant.usageToday(c.user.id)));

  /**
   * Morning Decode metadata (no transcript). One shared briefing per UTC day.
   * Legacy `/daily-brief` paths stay as aliases for older clients.
   */
  const morningDecodeMeta = async () => (await morningDecode.today());
  const morningDecodeAudio = async () => {
    const audio = await morningDecode.audioToday();
    if (!audio) return Response.json({ error: 'Morning Decode audio is not available yet.', code: 'AUDIO_UNAVAILABLE' }, { status: 404 });
    return new Response(new Uint8Array(audio.bytes), {
      status: 200,
      headers: {
        'Content-Type': audio.contentType,
        'Cache-Control': 'private, max-age=3600',
      },
    });
  };
  routes.get('/morning-decode', morningDecodeMeta);
  routes.get('/morning-decode/audio', morningDecodeAudio);
  routes.get('/daily-brief', morningDecodeMeta);
  routes.get('/daily-brief/audio', morningDecodeAudio);

  /** Voice chat: whether this server can read replies aloud; otherwise the app uses the browser's voice. */
  routes.get('/speech', () => ({ available: !!deps.speech }));

  /**
   * Voice chat: one reply as audio. 503 `TTS_NOT_CONFIGURED` when there is no voice on this server
   * (the app asks GET /speech first); 429 when the user asks for more speech than the window allows.
   */
  routes.post('/speech', async c => {
    if (!deps.speech) return Response.json({ error: 'Voice replies are not set up on this server.', code: 'TTS_NOT_CONFIGURED' }, { status: 503 });
    const body = await parseJson(c.request, speechBody);
    if ('response' in body) return body.response;
    const since = now() - SPEECH_LIMIT.windowMs;
    const recent = (spoken.get(c.user.id) ?? []).filter(t => t > since);
    if (recent.length >= SPEECH_LIMIT.count) {
      spoken.set(c.user.id, recent);
      return Response.json({ error: 'Too many spoken replies. Try again in a few minutes.', code: 'SPEECH_RATE_LIMITED' }, { status: 429 });
    }
    spoken.set(c.user.id, [...recent, now()]);
    const audio = await deps.speech.speak(body.data.text, c.request.signal);
    return new Response(new Uint8Array(audio.bytes), { status: 200, headers: { 'Content-Type': audio.contentType, 'Cache-Control': 'no-store' } });
  }, { parse: 'none' });

  /** Voice typing: whether the chat box should offer a microphone. */
  routes.get('/transcribe', () => ({ available: !!deps.transcriber }));

  /** Voice typing: one recording as text. The text goes back to the chat box; nothing is sent or stored. */
  routes.post('/transcribe', async c => {
    if (!deps.transcriber) return Response.json({ error: 'Voice typing is not set up on this server.', code: 'STT_NOT_CONFIGURED' }, { status: 503 });
    const body = await parseJson(await limitedRequestBody(c.request, TRANSCRIBE_MAX_CHARS + 1024), transcribeBody);
    if ('response' in body) return body.response;
    const since = now() - TRANSCRIBE_LIMIT.windowMs;
    const recent = (transcribed.get(c.user.id) ?? []).filter(t => t > since);
    if (recent.length >= TRANSCRIBE_LIMIT.count) {
      transcribed.set(c.user.id, recent);
      return Response.json({ error: 'Too many recordings. Try again in a few minutes.', code: 'TRANSCRIBE_RATE_LIMITED' }, { status: 429 });
    }
    transcribed.set(c.user.id, [...recent, now()]);
    return { text: await deps.transcriber.transcribe(body.data.audio, c.request.signal) };
  }, { parse: 'none' });

  /** What the assistant remembers about the caller. Users can delete one fact or all of them. */
  routes.get('/memories', async c => ({ memories: await deps.memories.list(c.user.id) }));
  routes.delete('/memories', async c => ({ deleted: await deps.memories.removeAll(c.user.id) }));
  routes.delete('/memories/:id', async c => {
    const memoryId = param(c, 'id');
    return memoryId && (await deps.memories.remove(c.user.id, memoryId))
      ? new Response(null, { status: 204 })
      : Response.json({ error: 'Memory not found.', code: 'NOT_FOUND' }, { status: 404 });
  });

  /**
   * What the caller taught the assistant (Customize AI → What I've learned). The assistant adds
   * lessons from the chat; the user can also write, edit and delete them here.
   */
  const lessonView = (l: Lesson) => ({ id: l.id, kind: l.kind, title: l.title, content: l.content, source: l.source, createdAt: l.createdAt, updatedAt: l.updatedAt });
  const lessonBody = z.strictObject({
    kind: z.enum(LESSON_KINDS),
    title: z.string().max(LESSON_LIMITS.titleMax * 2),
    content: z.string().max(LESSON_LIMITS.contentMax * 2),
  });
  routes.get('/lessons', async c => ({ lessons: (await deps.lessons.list(c.user.id)).map(lessonView), limits: { perUser: LESSON_LIMITS.perUser, titleMax: LESSON_LIMITS.titleMax, contentMax: LESSON_LIMITS.contentMax } }));
  routes.post('/lessons', async c => {
    const body = await parseJson(c.request, lessonBody);
    if ('response' in body) return body.response;
    const checked = checkLesson(body.data);
    if (!checked.ok) return validationError({ content: checked.error });
    if ((await deps.lessons.list(c.user.id)).length >= LESSON_LIMITS.perUser) {
      return Response.json({ error: `You can keep up to ${LESSON_LIMITS.perUser} lessons. Delete one first.`, code: 'LIMIT_REACHED' }, { status: 409 });
    }
    return Response.json(lessonView(await deps.lessons.add(c.user.id, checked.lesson, 'USER')), { status: 201 });
  }, { parse: 'none' });
  routes.patch('/lessons/:id', async c => {
    const lessonId = param(c, 'id');
    if (!lessonId) return Response.json({ error: 'Lesson not found.', code: 'NOT_FOUND' }, { status: 404 });
    const body = await parseJson(c.request, lessonBody);
    if ('response' in body) return body.response;
    const checked = checkLesson(body.data);
    if (!checked.ok) return validationError({ content: checked.error });
    const updated = await deps.lessons.update(c.user.id, lessonId, checked.lesson);
    return updated ? lessonView(updated) : Response.json({ error: 'Lesson not found.', code: 'NOT_FOUND' }, { status: 404 });
  }, { parse: 'none' });
  routes.delete('/lessons/:id', async c => {
    const lessonId = param(c, 'id');
    return lessonId && (await deps.lessons.remove(c.user.id, lessonId))
      ? new Response(null, { status: 204 })
      : Response.json({ error: 'Lesson not found.', code: 'NOT_FOUND' }, { status: 404 });
  });

  /**
   * What the app noticed in the caller's replay trades (Customize AI → Noticed). Computed from the
   * trades; the user says which are right. `trades` and `minTrades` tell the page why a list is empty.
   */
  const insightView = (i: Insight) => {
    const { tradeIds: _examples, ...evidence } = i.evidence;
    return { id: i.id, key: i.key, title: i.title, detail: i.detail, status: i.status, evidence, createdAt: i.createdAt, updatedAt: i.updatedAt };
  };
  const insightList = (r: { insights: Insight[]; trades: number }) => ({ insights: r.insights.map(insightView), trades: r.trades, minTrades: INSIGHT_LIMITS.minTrades });
  routes.get('/insights', async c => insightList(deps.insights ? await deps.insights.list(c.user.id) : { insights: [], trades: 0 }));
  routes.post('/insights/refresh', async c => insightList(deps.insights ? await deps.insights.refresh(c.user.id) : { insights: [], trades: 0 }));
  routes.patch('/insights/:id', async c => {
    const insightId = param(c, 'id');
    const body = await parseJson(c.request, z.strictObject({ status: z.enum(INSIGHT_STATUSES) }));
    if ('response' in body) return body.response;
    const updated = insightId && deps.insights ? await deps.insights.setStatus(c.user.id, insightId, body.data.status) : null;
    return updated ? { insight: insightView(updated) } : Response.json({ error: 'Pattern not found.', code: 'NOT_FOUND' }, { status: 404 });
  }, { parse: 'none' });

  /**
   * A file for the assistant: a picture (PNG, JPEG, WebP), a PDF or a text file (TXT, CSV, MD), as
   * a base64 data URL. Send its id with a message in `attachments`. Files not sent within a day go.
   */
  routes.post('/attachments', async c => {
    const body = await parseJson(await limitedRequestBody(c.request, UPLOAD_BODY + 1024), uploadBody);
    if ('response' in body) return body.response;
    const bytes = decodeDataUrl(body.data.data);
    if (!bytes) return validationError({ data: 'Send the file as a base64 data URL.' });
    return Response.json(await deps.attachments.upload(c.user.id, { fileName: body.data.name, bytes }), { status: 201 });
  }, { parse: 'none' });

  /** Files sent with questions, newest first. */
  routes.get('/attachments', async c => ({ attachments: await deps.attachments.list(c.user.id, pageSize(c.query.limit)) }));

  /** The note and status of one file (the note is written in the background after upload). */
  routes.get('/attachments/:id/info', async c => {
    const fileId = param(c, 'id');
    const file = fileId && (await deps.attachments.get(c.user.id, fileId));
    return file ? file : Response.json({ error: 'File not found.', code: 'NOT_FOUND' }, { status: 404 });
  });

  /** A file's bytes. Only its owner can load it (the session cookie rides along with <img>). */
  routes.get('/attachments/:id', async c => {
    const fileId = param(c, 'id');
    const file = fileId && (await deps.attachments.data(c.user.id, fileId));
    if (!file) return Response.json({ error: 'File not found.', code: 'NOT_FOUND' }, { status: 404 });
    return new Response(file.data as Uint8Array<ArrayBuffer>, { headers: {
      'Content-Type': file.contentType.startsWith('text/') ? `${file.contentType}; charset=utf-8` : file.contentType,
      // A file never changes (a new upload gets a new id).
      'Cache-Control': 'private, max-age=86400, immutable',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
    } });
  });

  routes.delete('/attachments/:id', async c => {
    const fileId = param(c, 'id');
    return fileId && (await deps.attachments.remove(c.user.id, fileId))
      ? new Response(null, { status: 204 })
      : Response.json({ error: 'File not found.', code: 'NOT_FOUND' }, { status: 404 });
  });

  routes.post('/conversations', async c => {
    const body = await parseJson(c.request, createBody);
    if ('response' in body) return body.response;
    return Response.json(await conversations.create(c.user.id, body.data.title, body.data.page), { status: 201 });
  }, { parse: 'none' });

  routes.get('/conversations', async c => {
    const status = c.query.status === 'ARCHIVED' ? 'ARCHIVED' : 'ACTIVE';
    const before = c.query.before ? new Date(c.query.before!) : undefined;
    if (before && Number.isNaN(before.getTime())) return validationError({ before: 'Use an ISO timestamp.' });
    const page = c.query.page;
    if (page !== undefined && !(APP_PAGES as readonly string[]).includes(page)) return validationError({ page: `Use one of ${APP_PAGES.join(', ')}.` });
    const items = await conversations.list(c.user.id, { status, limit: pageSize(c.query.limit), before, page });
    return ({ conversations: items, nextBefore: items.length ? items.at(-1)!.updatedAt.toISOString() : null });
  });

  routes.get('/conversations/:id', async c => {
    const conversationId = param(c, 'id');
    const conversation = conversationId && (await conversations.get(c.user.id, conversationId));
    return conversation ? (conversation) : notFound();
  });

  routes.patch('/conversations/:id', async c => {
    const conversationId = param(c, 'id');
    if (!conversationId) return notFound();
    const body = await parseJson(c.request, updateBody);
    if ('response' in body) return body.response;
    const updated = await conversations.update(c.user.id, conversationId, body.data);
    return updated ? (updated) : notFound();
  }, { parse: 'none' });

  routes.delete('/conversations/:id', async c => {
    const conversationId = param(c, 'id');
    return conversationId && (await conversations.remove(c.user.id, conversationId)) ? new Response(null, { status: 204 }) : notFound();
  });

  routes.get('/conversations/:id/messages', async c => {
    const conversationId = param(c, 'id');
    const before = c.query.before;
    if (!conversationId || (before && !id.safeParse(before).success)) return notFound();
    const list = await conversations.messages(c.user.id, conversationId, { limit: pageSize(c.query.limit), beforeId: before });
    return list ? ({ messages: list }) : notFound();
  });

  /**
   * Send a message. Default: server-sent events (`user_message`, `status`, `delta`, `block`,
   * `assistant_message`, `error`, `done`). With `"stream": false`: one JSON response.
   */
  routes.post('/conversations/:id/messages', async c => {
    const conversationId = param(c, 'id');
    if (!conversationId) return notFound();
    const body = await parseJson(c.request, messageBody);
    if ('response' in body) return body.response;

    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, c.request.signal]);
    const turn = assistant.sendMessage({ userId: c.user.id, conversationId, content: body.data.content, modelId: body.data.model, mode: body.data.mode, context: body.data.context, replaceFrom: body.data.replaceFrom, rework: body.data.rework, chartImage: body.data.chartImage, attachments: body.data.attachments, signal })[Symbol.asyncIterator]();
    // Pull the first event before responding so validation/quota/config errors get real status codes.
    const first = await turn.next();

    if (!body.data.stream) {
      const events: TurnEvent[] = first.done ? [] : [first.value];
      for (let next = await turn.next(); !next.done; next = await turn.next()) events.push(next.value);
      const pick = <T extends TurnEvent['type']>(type: T) => events.find(e => e.type === type) as Extract<TurnEvent, { type: T }> | undefined;
      return Response.json({ userMessage: pick('user_message')?.message, assistantMessage: pick('assistant_message')?.message }, { status: 201 });
    }

    return eventStream({
      iterator: turn,
      first,
      signal,
      abort: () => controller.abort(),
      errorBody(error) {
        const known = errorBody(error);
        if (!known && !signal.aborted) console.error('[ai] turn failed', error);
        return known ?? { error: 'The assistant failed to reply.', code: 'INTERNAL' };
      },
    });
  }, { parse: 'none' });

  routes.post('/conversations/:id/messages/:messageId/strategies', async c => {
    const conversationId = param(c, 'id'), messageId = param(c, 'messageId');
    if (!conversationId || !messageId) return notFound();
    const body = await parseJson(c.request, saveDraftBody);
    if ('response' in body) return body.response;
    const result = await conversations.saveDraft(c.user.id, conversationId, messageId, body.data.draftId);
    if (result.ok) return Response.json({ strategyId: result.strategyId, alreadySaved: result.alreadySaved }, { status: result.alreadySaved ? 200 : 201 });
    if (result.error === 'INVALID_DRAFT') return Response.json({ error: 'This draft is no longer valid (e.g. its market was delisted).', code: 'INVALID_DRAFT', fields: result.errors }, { status: 422 });
    return Response.json({ error: result.error === 'DRAFT_NOT_FOUND' ? 'Strategy draft not found in this message.' : 'Message not found.', code: result.error }, { status: 404 });
  }, { parse: 'none' });

  return routes;
}
