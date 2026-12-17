// Storage for the community: users (mirrored authors), posts and replies, media, likes, saves,
// follows, reports and the daily-research log. SQLite, synchronous; every multi-step write is a
// transaction.
import type { Database } from 'bun:sqlite';
import type { Cursor, ReportReason } from './domain/rules';

export type Author = { id: string; username: string | null; displayName: string; avatarUrl: string | null; verified: boolean };

export type MediaRecord = {
  id: string;
  ownerId: string;
  postId: string | null;
  position: number;
  kind: 'image' | 'video';
  status: 'processing' | 'ready' | 'failed';
  file: string | null;
  sourceFormat: string | null;
  sourceFile: string | null;
  byteSize: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  /** 0–100 while a video is being encoded. */
  progress: number;
  error: string | null;
  createdAt: number;
};

/** A post as stored, plus what the viewing user did with it. */
export type PostRecord = {
  id: string;
  body: string;
  exchange: string | null;
  symbol: string | null;
  likeCount: number;
  replyCount: number;
  isEditorsPick: boolean;
  hidden: boolean;
  /** Has media that is still being processed (or failed); only the author sees the post. */
  pending: boolean;
  createdAt: number;
  editedAt: number | null;
  parentId: string | null;
  rootId: string | null;
  author: Author;
  replyTo: { id: string; username: string | null; displayName: string } | null;
  liked: boolean;
  bookmarked: boolean;
  followingAuthor: boolean;
  /** Sort key of this row in its list, for the next cursor (ms since epoch). */
  sortAt: number;
  media: MediaRecord[];
};

export type FeedQuery = {
  viewerId: string;
  tab: 'foryou' | 'editors' | 'following' | 'saved';
  authorId?: string;
  /** With `authorId`: their top-level posts, their replies, or everything of theirs with media. */
  kind?: 'posts' | 'replies' | 'media';
  instrument?: { exchange: string; symbol: string };
  before?: Cursor;
  limit: number;
};

export type UserSummary = { author: Author; postCount: number; followerCount: number; followingCount: number; following: boolean; isSystem: boolean };

type PostRow = {
  id: string; body: string; exchange: string | null; symbol: string | null; likeCount: number; replyCount: number;
  isEditorsPick: number; hiddenAt: number | null; createdAt: number; editedAt: number | null; parentId: string | null; rootId: string | null;
  authorId: string; username: string | null; displayName: string; avatarUrl: string | null; verified: number;
  replyToUserId: string | null; replyToUsername: string | null; replyToName: string | null;
  liked: number; bookmarked: number; followingAuthor: number; pending: number; sortAt: number;
};

const MEDIA_COLUMNS = `
  id, owner_id AS ownerId, post_id AS postId, position, kind, status, file, source_format AS sourceFormat, source_file AS sourceFile,
  byte_size AS byteSize, width, height, duration_ms AS durationMs, progress, error, created_at AS createdAt`;

const postColumns = (sort: string) => `
  p.id, p.body, p.exchange, p.symbol, p.like_count AS likeCount, p.reply_count AS replyCount,
  p.is_editors_pick AS isEditorsPick, p.hidden_at AS hiddenAt, p.created_at AS createdAt, p.edited_at AS editedAt,
  p.parent_id AS parentId, p.root_id AS rootId,
  u.id AS authorId, u.username, u.display_name AS displayName, u.avatar_url AS avatarUrl, u.verified,
  pu.id AS replyToUserId, pu.username AS replyToUsername, pu.display_name AS replyToName,
  EXISTS (SELECT 1 FROM likes l WHERE l.post_id = p.id AND l.user_id = $viewer) AS liked,
  EXISTS (SELECT 1 FROM bookmarks b WHERE b.post_id = p.id AND b.user_id = $viewer) AS bookmarked,
  EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = $viewer AND f.followee_id = p.author_id) AS followingAuthor,
  EXISTS (SELECT 1 FROM media m WHERE m.post_id = p.id AND m.status = 'processing') AS pending,
  ${sort} AS sortAt`;

/** Only posts of active authors. */
const POST_FROM = `
  FROM posts p
  JOIN users u ON u.id = p.author_id AND u.active = 1
  LEFT JOIN posts pp ON pp.id = p.parent_id
  LEFT JOIN users pu ON pu.id = pp.author_id AND pu.active = 1`;

/**
 * Hidden posts and posts with a video still encoding are only visible to their author. A video that
 * failed to encode does not hold the post back (it would stay invisible for good): the post shows
 * without it, unless nothing would be left to show.
 */
const VISIBLE = `(p.author_id = $viewer OR (p.hidden_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM media m WHERE m.post_id = p.id AND m.status = 'processing')
  AND (p.body <> '' OR EXISTS (SELECT 1 FROM media m WHERE m.post_id = p.id AND m.status = 'ready'))))`;

export class MediaAttachError extends Error {}

export class CommunityRepository {
  private lastStamp = 0;

  constructor(private readonly db: Database, private readonly now: () => number = Date.now) {}

  /** Milliseconds since epoch, strictly increasing, so rows written in one burst keep their order. */
  private stamp(): number {
    this.lastStamp = Math.max(this.now(), this.lastStamp + 1);
    return this.lastStamp;
  }

  // --- Users ---------------------------------------------------------------------------------

  /** Creates or refreshes the mirror of an account. A deactivated account becomes active again. */
  upsertUser(user: { id: string; username: string | null; displayName: string; avatarUrl: string | null; verified?: boolean; isSystem?: boolean }) {
    const at = this.stamp();
    this.db.query(`
      INSERT INTO users (id, username, display_name, avatar_url, verified, is_system, active, created_at, updated_at)
      VALUES ($id, $username, $displayName, $avatarUrl, $verified, $isSystem, 1, $at, $at)
      ON CONFLICT (id) DO UPDATE SET username = excluded.username, display_name = excluded.display_name, avatar_url = excluded.avatar_url,
        verified = excluded.verified, is_system = excluded.is_system, active = 1, updated_at = excluded.updated_at
    `).run({ id: user.id, username: user.username, displayName: user.displayName, avatarUrl: user.avatarUrl, verified: user.verified ? 1 : 0, isSystem: user.isSystem ? 1 : 0, at });
  }

  isActiveUser(userId: string): boolean {
    return !!this.db.query('SELECT 1 FROM users WHERE id = $id AND active = 1').get({ id: userId });
  }

  isSystemUser(userId: string): boolean {
    return !!this.db.query('SELECT 1 FROM users WHERE id = $id AND is_system = 1').get({ id: userId });
  }

  /**
   * Hides everything an account posted without deleting it (an account deletion can still be
   * cancelled). The account's next signed-in request makes it active again.
   */
  deactivateUser(userId: string): boolean {
    return this.db.query('UPDATE users SET active = 0 WHERE id = $id AND is_system = 0').run({ id: userId }).changes > 0;
  }

  /** Removes an account with everything it posted, liked, saved and followed. Media files are swept afterwards. */
  deleteUser(userId: string): boolean {
    return this.db.query('DELETE FROM users WHERE id = $id AND is_system = 0').run({ id: userId }).changes > 0;
  }

  userSummary(viewerId: string, userId: string): UserSummary | null {
    const row = this.db.query<{
      id: string; username: string | null; displayName: string; avatarUrl: string | null; verified: number; isSystem: number;
      postCount: number; followerCount: number; followingCount: number; following: number;
    }, { viewer: string; id: string }>(`
      SELECT u.id, u.username, u.display_name AS displayName, u.avatar_url AS avatarUrl, u.verified, u.is_system AS isSystem,
        (SELECT count(*) FROM posts p WHERE p.author_id = u.id AND p.parent_id IS NULL AND ${VISIBLE}) AS postCount,
        (SELECT count(*) FROM follows f JOIN users fu ON fu.id = f.follower_id AND fu.active = 1 WHERE f.followee_id = u.id) AS followerCount,
        (SELECT count(*) FROM follows f JOIN users fu ON fu.id = f.followee_id AND fu.active = 1 WHERE f.follower_id = u.id) AS followingCount,
        EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = $viewer AND f.followee_id = u.id) AS following
      FROM users u WHERE u.id = $id AND u.active = 1
    `).get({ viewer: viewerId, id: userId });
    if (!row) return null;
    return {
      author: { id: row.id, username: row.username, displayName: row.displayName, avatarUrl: row.avatarUrl, verified: !!row.verified },
      postCount: row.postCount, followerCount: row.followerCount, followingCount: row.followingCount, following: !!row.following, isSystem: !!row.isSystem,
    };
  }

  // --- Posts ---------------------------------------------------------------------------------

  private toPosts(rows: PostRow[]): PostRecord[] {
    if (!rows.length) return [];
    const media = new Map<string, MediaRecord[]>();
    const placeholders = rows.map(() => '?').join(',');
    const items = this.db.prepare<MediaRecord, string[]>(`SELECT ${MEDIA_COLUMNS} FROM media WHERE post_id IN (${placeholders}) ORDER BY position, created_at`).all(...rows.map(r => r.id));
    for (const m of items) media.set(m.postId!, [...(media.get(m.postId!) ?? []), m]);
    return rows.map(r => ({
      id: r.id, body: r.body, exchange: r.exchange, symbol: r.symbol, likeCount: r.likeCount, replyCount: r.replyCount,
      isEditorsPick: !!r.isEditorsPick, hidden: r.hiddenAt !== null, pending: !!r.pending, createdAt: r.createdAt, editedAt: r.editedAt,
      parentId: r.parentId, rootId: r.rootId,
      author: { id: r.authorId, username: r.username, displayName: r.displayName, avatarUrl: r.avatarUrl, verified: !!r.verified },
      replyTo: r.replyToUserId ? { id: r.replyToUserId, username: r.replyToUsername, displayName: r.replyToName ?? 'Trader' } : null,
      liked: !!r.liked, bookmarked: !!r.bookmarked, followingAuthor: !!r.followingAuthor, sortAt: r.sortAt, media: media.get(r.id) ?? [],
    }));
  }

  /**
   * Inserts a post or reply and attaches the author's uploaded media, in one transaction. Throws
   * MediaAttachError when a media id is not an unattached upload of the author.
   */
  createPost(input: {
    authorId: string; parentId: string | null; rootId: string | null; body: string; exchange: string | null; symbol: string | null;
    mediaIds: string[]; editorsPick?: boolean;
  }): string {
    const id = crypto.randomUUID();
    this.db.transaction(() => {
      this.db.query(`
        INSERT INTO posts (id, author_id, parent_id, root_id, body, exchange, symbol, is_editors_pick, created_at)
        VALUES ($id, $authorId, $parentId, $rootId, $body, $exchange, $symbol, $pick, $at)
      `).run({ id, authorId: input.authorId, parentId: input.parentId, rootId: input.rootId, body: input.body, exchange: input.exchange, symbol: input.symbol, pick: input.editorsPick ? 1 : 0, at: this.stamp() });
      input.mediaIds.forEach((mediaId, position) => {
        const { changes } = this.db.query(`
          UPDATE media SET post_id = $id, position = $position WHERE id = $mediaId AND owner_id = $authorId AND post_id IS NULL AND status <> 'failed'
        `).run({ id, position, mediaId, authorId: input.authorId });
        if (changes !== 1) throw new MediaAttachError(mediaId);
      });
    })();
    return id;
  }

  /** Visible posts only (active author; hidden or still-processing posts only for their author). */
  findPost(viewerId: string, postId: string): PostRecord | null {
    const row = this.db.query<PostRow, { viewer: string; id: string }>(
      `SELECT ${postColumns('p.created_at')} ${POST_FROM} WHERE p.id = $id AND ${VISIBLE}`,
    ).get({ viewer: viewerId, id: postId });
    return row ? this.toPosts([row])[0]! : null;
  }

  /** Newest first. */
  feed(q: FeedQuery): PostRecord[] {
    const where = [VISIBLE];
    const params: Record<string, string | number> = { viewer: q.viewerId, limit: q.limit };
    let sort = 'p.created_at';
    let join = '';
    if (q.tab === 'saved') {
      join = 'JOIN bookmarks sb ON sb.post_id = p.id AND sb.user_id = $viewer';
      sort = 'sb.created_at';
    } else if (q.authorId && q.kind === 'replies') {
      where.push('p.parent_id IS NOT NULL');
    } else if (q.authorId && q.kind === 'media') {
      where.push(`EXISTS (SELECT 1 FROM media pm WHERE pm.post_id = p.id AND pm.status = 'ready')`);
    } else {
      where.push('p.parent_id IS NULL');
    }
    if (q.tab === 'editors') where.push('p.is_editors_pick = 1');
    if (q.tab === 'following') where.push('EXISTS (SELECT 1 FROM follows ff WHERE ff.follower_id = $viewer AND ff.followee_id = p.author_id)');
    if (q.authorId) { where.push('p.author_id = $author'); params.author = q.authorId; }
    if (q.instrument) {
      where.push('p.symbol = $symbol AND p.exchange = $exchange');
      params.symbol = q.instrument.symbol;
      params.exchange = q.instrument.exchange;
    }
    if (q.before) { where.push(`(${sort}, p.id) < ($at, $cursorId)`); params.at = q.before.at; params.cursorId = q.before.id; }
    const rows = this.db.query<PostRow, typeof params>(
      `SELECT ${postColumns(sort)} ${POST_FROM} ${join} WHERE ${where.join(' AND ')} ORDER BY ${sort} DESC, p.id DESC LIMIT $limit`,
    ).all(params);
    return this.toPosts(rows);
  }

  /** Direct replies to a post, oldest first. */
  replies(viewerId: string, parentId: string, after: Cursor | undefined, limit: number): PostRecord[] {
    return this.listReplies('p.parent_id = $target', viewerId, parentId, after, limit);
  }

  /** Every reply in a top-level post's thread, at any depth, oldest first. */
  threadReplies(viewerId: string, rootId: string, after: Cursor | undefined, limit: number): PostRecord[] {
    return this.listReplies('p.root_id = $target', viewerId, rootId, after, limit);
  }

  private listReplies(match: string, viewerId: string, target: string, after: Cursor | undefined, limit: number): PostRecord[] {
    const params: Record<string, string | number> = { viewer: viewerId, target, limit };
    let cursor = '';
    if (after) { cursor = 'AND (p.created_at, p.id) > ($at, $cursorId)'; params.at = after.at; params.cursorId = after.id; }
    const rows = this.db.query<PostRow, typeof params>(
      `SELECT ${postColumns('p.created_at')} ${POST_FROM} WHERE ${match} AND ${VISIBLE} ${cursor} ORDER BY p.created_at ASC, p.id ASC LIMIT $limit`,
    ).all(params);
    return this.toPosts(rows);
  }

  /** The chain of posts above a reply, from the top-level post down to its parent. Invisible ones are left out. */
  ancestors(viewerId: string, post: { parentId: string | null }): PostRecord[] {
    const chain: PostRecord[] = [];
    let next = post.parentId;
    for (let depth = 0; next && depth < 100; depth++) {
      const visible = this.findPost(viewerId, next);
      if (visible) chain.unshift(visible);
      next = visible?.parentId ?? this.db.query<{ parentId: string | null }, { id: string }>('SELECT parent_id AS parentId FROM posts WHERE id = $id').get({ id: next })?.parentId ?? null;
    }
    return chain;
  }

  editPost(authorId: string, postId: string, body: string): boolean {
    return this.db.query('UPDATE posts SET body = $body, edited_at = $at WHERE id = $id AND author_id = $authorId')
      .run({ body, at: this.stamp(), id: postId, authorId }).changes > 0;
  }

  /** Deletes a post with its whole reply tree. Returns the ids of the media that went with it, so their files can be removed. */
  deletePost(postId: string): string[] {
    return this.db.transaction(() => {
      const media = this.db.query<{ id: string }, { id: string }>(`
        WITH RECURSIVE tree(id) AS (SELECT id FROM posts WHERE id = $id UNION ALL SELECT c.id FROM posts c JOIN tree t ON c.parent_id = t.id)
        SELECT m.id FROM media m WHERE m.post_id IN (SELECT id FROM tree)
      `).all({ id: postId }).map(m => m.id);
      this.db.query('DELETE FROM posts WHERE id = $id').run({ id: postId });
      return media;
    })();
  }

  setEditorsPick(postId: string, pick: boolean): boolean {
    return this.db.query('UPDATE posts SET is_editors_pick = $pick WHERE id = $id').run({ pick: pick ? 1 : 0, id: postId }).changes > 0;
  }

  /** Posts (`replies: false`) or replies the author wrote since `since`. */
  countPostsSince(authorId: string, since: number, replies: boolean): number {
    return this.db.query<{ n: number }, { authorId: string; since: number }>(
      `SELECT count(*) AS n FROM posts WHERE author_id = $authorId AND created_at >= $since AND parent_id IS ${replies ? 'NOT NULL' : 'NULL'}`,
    ).get({ authorId, since })!.n;
  }

  // --- Interactions --------------------------------------------------------------------------

  /** Idempotent. Returns the post's like count afterwards. */
  setLike(userId: string, postId: string, liked: boolean): number {
    if (liked) this.db.query('INSERT OR IGNORE INTO likes (post_id, user_id, created_at) VALUES ($postId, $userId, $at)').run({ postId, userId, at: this.stamp() });
    else this.db.query('DELETE FROM likes WHERE post_id = $postId AND user_id = $userId').run({ postId, userId });
    return this.db.query<{ n: number }, { id: string }>('SELECT like_count AS n FROM posts WHERE id = $id').get({ id: postId })?.n ?? 0;
  }

  setBookmark(userId: string, postId: string, saved: boolean): void {
    if (saved) this.db.query('INSERT OR IGNORE INTO bookmarks (post_id, user_id, created_at) VALUES ($postId, $userId, $at)').run({ postId, userId, at: this.stamp() });
    else this.db.query('DELETE FROM bookmarks WHERE post_id = $postId AND user_id = $userId').run({ postId, userId });
  }

  setFollow(followerId: string, followeeId: string, following: boolean): void {
    if (following) this.db.query('INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) VALUES ($followerId, $followeeId, $at)').run({ followerId, followeeId, at: this.stamp() });
    else this.db.query('DELETE FROM follows WHERE follower_id = $followerId AND followee_id = $followeeId').run({ followerId, followeeId });
  }

  /** Stores the report (a repeat report updates the reason) and hides the post once `hideAt` users reported it. */
  report(input: { postId: string; reporterId: string; reason: ReportReason; details: string | null; hideAt: number }): { hidden: boolean } {
    return this.db.transaction(() => {
      const at = this.stamp();
      this.db.query(`
        INSERT INTO reports (post_id, reporter_id, reason, details, created_at) VALUES ($postId, $reporterId, $reason, $details, $at)
        ON CONFLICT (post_id, reporter_id) DO UPDATE SET reason = excluded.reason, details = excluded.details
      `).run({ postId: input.postId, reporterId: input.reporterId, reason: input.reason, details: input.details, at });
      const { n } = this.db.query<{ n: number }, { id: string }>('SELECT count(*) AS n FROM reports WHERE post_id = $id AND resolved_at IS NULL').get({ id: input.postId })!;
      // The system account's posts (the daily research) are never hidden by reports alone.
      const hide = n >= input.hideAt && !this.db.query('SELECT 1 FROM posts p JOIN users u ON u.id = p.author_id WHERE p.id = $id AND u.is_system = 1').get({ id: input.postId });
      if (hide) this.db.query('UPDATE posts SET hidden_at = $at WHERE id = $id AND hidden_at IS NULL').run({ at, id: input.postId });
      return { hidden: hide };
    })();
  }

  /** A moderator cleared the post: it is shown again and its open reports are closed, so the count starts over. */
  unhidePost(postId: string): boolean {
    return this.db.transaction(() => {
      const at = this.stamp();
      const found = this.db.query('UPDATE posts SET hidden_at = NULL WHERE id = $id').run({ id: postId }).changes > 0;
      if (found) this.db.query('UPDATE reports SET resolved_at = $at WHERE post_id = $id AND resolved_at IS NULL').run({ at, id: postId });
      return found;
    })();
  }

  // --- Media ---------------------------------------------------------------------------------

  insertMedia(m: {
    id: string; ownerId: string; kind: 'image' | 'video'; status: MediaRecord['status']; file: string | null; sourceFormat?: string | null; sourceFile?: string | null;
    byteSize: number; width: number | null; height: number | null; durationMs: number | null;
  }): MediaRecord {
    this.db.query(`
      INSERT INTO media (id, owner_id, kind, status, file, source_format, source_file, byte_size, width, height, duration_ms, created_at)
      VALUES ($id, $ownerId, $kind, $status, $file, $sourceFormat, $sourceFile, $byteSize, $width, $height, $durationMs, $at)
    `).run({ ...m, sourceFormat: m.sourceFormat ?? null, sourceFile: m.sourceFile ?? null, at: this.stamp() });
    return this.media(m.id)!;
  }

  media(id: string): MediaRecord | null {
    return this.db.query<MediaRecord, { id: string }>(`SELECT ${MEDIA_COLUMNS} FROM media WHERE id = $id`).get({ id });
  }

  setMediaProgress(id: string, progress: number): void {
    this.db.query(`UPDATE media SET progress = $progress WHERE id = $id AND status = 'processing'`).run({ id, progress: Math.max(0, Math.min(100, Math.round(progress))) });
  }

  finishMedia(id: string, result: { file: string; width: number; height: number; durationMs: number }): void {
    this.db.query(`UPDATE media SET status = 'ready', progress = 100, error = NULL, source_file = NULL, file = $file, width = $width, height = $height, duration_ms = $durationMs WHERE id = $id`).run({ id, ...result });
  }

  failMedia(id: string, error: string): void {
    this.db.query(`UPDATE media SET status = 'failed', error = $error WHERE id = $id`).run({ id, error: error.slice(0, 500) });
  }

  /** Videos whose encoding was interrupted (the process stopped); they are queued again at start-up. */
  processingMedia(): MediaRecord[] {
    return this.db.query<MediaRecord, []>(`SELECT ${MEDIA_COLUMNS} FROM media WHERE status = 'processing' ORDER BY created_at`).all();
  }

  /** Deletes an upload that was never attached to a post. Only its owner may. */
  deleteUnattachedMedia(id: string, ownerId: string): boolean {
    return this.db.query('DELETE FROM media WHERE id = $id AND owner_id = $ownerId AND post_id IS NULL').run({ id, ownerId }).changes > 0;
  }

  /** Removes uploads that were never posted. Returns their ids. */
  deleteAbandonedMedia(olderThan: number): string[] {
    return this.db.query<{ id: string }, { olderThan: number }>('DELETE FROM media WHERE post_id IS NULL AND created_at < $olderThan RETURNING id').all({ olderThan }).map(r => r.id);
  }

  mediaIds(): Set<string> {
    return new Set(this.db.query<{ id: string }, []>('SELECT id FROM media').all().map(r => r.id));
  }

  countUploadsSince(ownerId: string, since: number): number {
    return this.db.query<{ n: number }, { ownerId: string; since: number }>('SELECT count(*) AS n FROM media WHERE owner_id = $ownerId AND created_at >= $since').get({ ownerId, since })!.n;
  }

  /**
   * Whether a media item's files may be served to anyone holding its link: it is ready, its owner
   * is active, and the post it belongs to (if any yet) is not hidden.
   */
  servableMedia(id: string): { kind: 'image' | 'video'; file: string } | null {
    return this.db.query<{ kind: 'image' | 'video'; file: string }, { id: string }>(`
      SELECT m.kind, m.file FROM media m
      JOIN users u ON u.id = m.owner_id AND u.active = 1
      LEFT JOIN posts p ON p.id = m.post_id
      WHERE m.id = $id AND m.status = 'ready' AND m.file IS NOT NULL AND p.hidden_at IS NULL
    `).get({ id });
  }

  // --- Daily research ------------------------------------------------------------------------

  researchRun(day: string): { day: string; postId: string | null } | null {
    return this.db.query<{ day: string; postId: string | null }, { day: string }>('SELECT day, post_id AS postId FROM research_runs WHERE day = $day').get({ day });
  }

  /** False when the day was already recorded (another run got there first). */
  recordResearchRun(day: string, postId: string): boolean {
    return this.db.query('INSERT OR IGNORE INTO research_runs (day, post_id, created_at) VALUES ($day, $postId, $at)').run({ day, postId, at: this.stamp() }).changes > 0;
  }

  forgetResearchRun(day: string): void {
    this.db.query('DELETE FROM research_runs WHERE day = $day').run({ day });
  }

  /** Runs `work` in one transaction; anything it throws rolls everything back. */
  transaction<T>(work: () => T): T {
    return this.db.transaction(work)();
  }

  postCount(): number {
    return this.db.query<{ n: number }, []>('SELECT count(*) AS n FROM posts').get()!.n;
  }
}
