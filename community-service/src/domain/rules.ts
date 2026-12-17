// Community rules: what a post, reply, report and upload may contain, rate limits, the moderation
// threshold and feed cursors. Plain TypeScript, no I/O.

export const LIMITS = {
  postBody: 5000,
  replyBody: 2000,
  reportDetails: 500,
  /** Images or videos attached to one post. */
  mediaPerPost: 4,
  videosPerPost: 1,
} as const;

export const PAGE = { default: 20, max: 50 } as const;
export const REPLY_PAGE = { default: 50, max: 200 } as const;

/** Sliding one-hour windows. The tradinggurukul.ai account is exempt. */
export const RATE_LIMITS = { postsPerHour: 10, repliesPerHour: 60, uploadsPerHour: 40 } as const;

/** A post reported by this many different users is hidden until a moderator looks at it. */
export const AUTO_HIDE_REPORTS = 5;

export const REPORT_REASONS = ['SPAM', 'HARASSMENT', 'MISLEADING', 'INAPPROPRIATE', 'OTHER'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

/** Labels the apps show, mapped to stored reasons (older app builds send these). */
const REASON_LABELS: Record<string, ReportReason> = {
  spam: 'SPAM',
  harassment: 'HARASSMENT',
  'misleading content': 'MISLEADING',
  misleading: 'MISLEADING',
  'other inappropriate content': 'INAPPROPRIATE',
  inappropriate: 'INAPPROPRIATE',
  other: 'OTHER',
};

/** A reason code ("SPAM") or an app label ("Misleading content"); anything else is OTHER with the text kept as details. */
export function parseReportReason(input: string): { reason: ReportReason; details: string | null } {
  const text = cleanText(input);
  const code = text.toUpperCase();
  if ((REPORT_REASONS as readonly string[]).includes(code)) return { reason: code as ReportReason, details: null };
  const known = REASON_LABELS[text.toLowerCase()];
  if (known) return { reason: known, details: null };
  return { reason: 'OTHER', details: text.slice(0, LIMITS.reportDetails) || null };
}

/**
 * User-written text: normalized line endings, control and invisible direction characters removed,
 * trailing spaces per line and runs of blank lines collapsed, trimmed.
 */
export function cleanText(input: string): string {
  return input
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f​-‏‪-‮⁦-⁩]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export type TextCheck = { ok: true; text: string } | { ok: false; message: string };

/** `allowEmpty` is for posts that carry media: a photo or video needs no caption. */
export function checkBody(input: string, max: number, what: 'Post' | 'Reply' | 'Comment', allowEmpty = false): TextCheck {
  const text = cleanText(input);
  if (!text && !allowEmpty) return { ok: false, message: `${what} can't be empty.` };
  // Length in code points, so an emoji counts once.
  if ([...text].length > max) return { ok: false, message: `${what} must be at most ${max} characters.` };
  return { ok: true, text };
}

/** "BTC/USDT", "btc-usdt", "BTC USDT" → "BTCUSDT". Null when it can't be a symbol. */
export function normalizeTicker(input: string): string | null {
  const symbol = input.trim().toUpperCase().replace(/[\s/\-_.:]/g, '');
  return /^[A-Z0-9]{2,30}$/.test(symbol) ? symbol : null;
}

/** Name shown for an author: full name from the profile, then account name, then username. */
export function displayName(a: { firstName?: string | null; lastName?: string | null; name?: string | null; username?: string | null }): string {
  const full = [a.firstName, a.lastName].map(s => s?.trim()).filter(Boolean).join(' ');
  return (full || a.name?.trim() || a.username?.trim() || 'Trader').slice(0, 80);
}

/** Avatars are web links, or a path on the web app's own origin (the tradinggurukul.ai logo). Profile fields are free text. */
export function safeImageUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  if (/^\/[A-Za-z0-9._~\-/]+$/.test(value) && !value.startsWith('//')) return value;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}

// --- Cursors ----------------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

export type Cursor = { at: number; id: string };

/** Opaque keyset cursor: base64url("<ms since epoch>.<id>"). */
export const encodeCursor = (c: Cursor) => Buffer.from(`${c.at}.${c.id}`).toString('base64url');

export function decodeCursor(cursor: string): Cursor | null {
  const [at, id] = Buffer.from(cursor, 'base64url').toString().split('.');
  if (!at || !/^\d{1,15}$/.test(at) || !id || !UUID.test(id)) return null;
  return { at: Number(at), id };
}
