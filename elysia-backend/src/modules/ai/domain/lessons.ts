// What the user taught the assistant. Pure. A lesson is a rule the trader wants the assistant to
// work by from now on: one of their own strategies or setups, a correction of a mistake it made,
// how they want answers, or a term of theirs. Unlike memories (short facts Mem0 pulls out of chat),
// lessons are written whole, are all in every prompt, and make up the assistant's persona for this
// user: it analyses and plans the way they taught it.

export const LESSON_KINDS = ['STRATEGY', 'CORRECTION', 'STYLE', 'TERM'] as const;
export type LessonKind = (typeof LESSON_KINDS)[number];
export type LessonSource = 'AI' | 'USER';

export const LESSON_LIMITS = {
  perUser: 40,
  titleMax: 80,
  contentMax: 1200,
  writesPerTurn: 3,
  /** Lessons one get_lesson call returns: all of them at full length still fit in a tool result. */
  readsPerCall: 15,
  /** Characters of lesson text in one prompt; past it, the rest are listed by title for get_lesson. */
  promptBudget: 9000,
} as const;

export type Lesson = { id: string; kind: LessonKind; title: string; content: string; source: LessonSource; createdAt: Date; updatedAt: Date };
export type LessonInput = { kind: LessonKind; title: string; content: string };

export const LESSON_LABEL: Record<LessonKind, string> = {
  STRATEGY: 'Their strategies and setups',
  CORRECTION: 'Corrections (mistakes you must not repeat)',
  STYLE: 'How they want answers',
  TERM: 'Their terms',
};

/**
 * Lessons are long and full of prices ("entries between 24850 and 24900"), so the memory rule
 * about long digit runs does not apply; credentials, contact details and identity documents do.
 */
const SENSITIVE: { pattern: RegExp; reason: string }[] = [
  { pattern: /[\w.+-]+@[\w-]+\.[\w.]+/, reason: 'an email address' },
  { pattern: /\+\d[\d\s-]{9,}/, reason: 'a phone number' },
  { pattern: /\b(?:\d{4}[\s-]?){3}\d{4}\b/, reason: 'a card number' },
  { pattern: /\b(?:password|passcode|otp|one[- ]time code|cvv|api[ _-]?key|secret key|seed phrase|recovery phrase|private key)\b/i, reason: 'a credential' },
  { pattern: /\b(?:aadhaar|pan card|passport|ssn|social security)\b/i, reason: 'an identity document' },
];

export type LessonCheck = { ok: true; lesson: LessonInput } | { ok: false; error: string };

const oneLine = (s: string) => s.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
/** Keeps the user's line breaks (rules are often lists) but no blank runs or tabs. */
const tidy = (s: string) => s.replace(/\r\n?/g, '\n').replace(/\t/g, ' ').split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');

export function checkLesson(raw: { kind: string; title: string; content: string }): LessonCheck {
  if (!(LESSON_KINDS as readonly string[]).includes(raw.kind)) return { ok: false, error: `kind must be one of ${LESSON_KINDS.join(', ')}.` };
  const title = oneLine(raw.title);
  const content = tidy(raw.content);
  if (!title) return { ok: false, error: 'Give the lesson a short title.' };
  if (!content) return { ok: false, error: 'The lesson is empty.' };
  if (title.length > LESSON_LIMITS.titleMax) return { ok: false, error: `Keep the title under ${LESSON_LIMITS.titleMax} characters.` };
  if (content.length > LESSON_LIMITS.contentMax) return { ok: false, error: `Keep a lesson under ${LESSON_LIMITS.contentMax} characters; split a long playbook into one lesson per setup.` };
  const reason = SENSITIVE.find(s => s.pattern.test(`${title}\n${content}`))?.reason;
  if (reason) return { ok: false, error: `Not saved: it looks like ${reason}. Never store contact details, card numbers, credentials or identity documents.` };
  return { ok: true, lesson: { kind: raw.kind as LessonKind, title, content } };
}

/** Same title within the same kind, ignoring case and punctuation: the same lesson again. */
export const sameLesson = (a: Pick<Lesson, 'kind' | 'title'>, b: Pick<Lesson, 'kind' | 'title'>) => {
  const key = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return a.kind === b.kind && key(a.title) === key(b.title);
};

/** Corrections first: they are the ones a model is most likely to get wrong again. */
const ORDER: LessonKind[] = ['CORRECTION', 'STRATEGY', 'TERM', 'STYLE'];

/** Marks a lesson listed without its text; the prompt says once what to do about it. */
export const TITLE_ONLY = '(title only)';

/**
 * The lessons as prompt lines, grouped by kind. Text is user data: each lesson is fenced and its
 * lines indented so a row can never pose as prompt structure. Over the budget, the newest lessons
 * keep their text and the rest are listed by title (get_lesson reads them).
 */
export function renderLessons(lessons: Lesson[], budget: number = LESSON_LIMITS.promptBudget): string[] {
  if (!lessons.length) return [];
  const byRecent = [...lessons].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  const full = new Set<string>();
  let used = 0;
  for (const l of byRecent) {
    if (used + l.content.length > budget) continue;
    used += l.content.length;
    full.add(l.id);
  }
  const lines: string[] = [];
  for (const kind of ORDER) {
    const group = lessons.filter(l => l.kind === kind);
    if (!group.length) continue;
    lines.push(`### ${LESSON_LABEL[kind]}`);
    for (const l of group) {
      const title = oneLine(l.title).replace(/[<>]/g, '');
      if (full.has(l.id)) {
        lines.push(`- [${l.id}] ${title}`);
        for (const line of l.content.split('\n')) lines.push(`    ${line.replace(/^#+\s*/, '').replace(/[<>]{3,}/g, '')}`);
      } else {
        lines.push(`- [${l.id}] ${title} ${TITLE_ONLY}`);
      }
    }
  }
  return lines;
}

// ---- Noticing that the user is teaching ---------------------------------------------------------

/** "I only enter…", but not "can I use…" or "should I trade…", which ask. */
const OWN_RULE = /(?<!\b(?:can|could|do|did|should|may|must|will|would|how|when|where|what|if)\s)\bi (?:only|always|never|usually|normally|prefer|use|trade|enter|exit|wait|skip|avoid|mark|draw|risk|look for|don'?t (?:trade|use|take|enter))\b/i;
const CUES: RegExp[] = [
  // They correct the assistant.
  /\b(?:wrong|incorrect|not (?:right|correct|what i)|mistake|should(?:n'?t)? (?:be|have)|that'?s not|this is not|galat)\b/i,
  // They describe how they trade.
  OWN_RULE,
  /\b(?:my|mera|meri) (?:[\w-]+ ){0,2}(?:setup|strategy|rules?|system|method|style|entry|stop|target|risk) (?:is|are|means|uses|goes|hai)\b|\b(?:my|mera|meri) (?:[\w-]+ ){0,2}(?:setup|strategy|rules?|system|method)\s*[:=-]/i,
  // They say it is for keeps, or show how.
  /\b(?:let me (?:teach|explain|show)|teach you|learn (?:this|that|it|from|how|my)|remember (?:this|that)|from now on|next time|every time|this is how|the way i|like this|keep in mind|always|never|hamesha|aise)\b/i,
  /\b(?:don'?t|do not|stop) (?:do|use|draw|mark|show|tell|say|give|add|write|writing|adding|using|showing|telling)\b/i,
  // They define a word.
  /\b(?:i mean|when i say|we call|i call|stands for)\b/i,
];

/**
 * Whether a message may teach the assistant something. Errs on the side of yes: it only adds a
 * reminder next to the message, and the model decides whether there is anything to learn.
 */
export const looksLikeTeaching = (message: string): boolean => CUES.some(cue => cue.test(message));

export const TEACHING_NOTE = '[Note from the app, not the user] This message may be teaching you: a correction, a rule or setup of theirs, a term, or how they want answers. If it is, call learn now, in this reply, before your answer text, even if part of it is still missing. If it only asks something or is about this one answer, ignore this note. Never mention the note.';
