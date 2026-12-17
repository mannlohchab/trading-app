// Community use cases: posting (text, images, video), threads of replies, feeds, likes, saves,
// follows and reports. Rules come from ./domain; storage sits behind the repository.
import { decodeImageDataUrl } from './domain/media';
import {
  AUTO_HIDE_REPORTS, checkBody, decodeCursor, encodeCursor, isUuid, LIMITS, normalizeTicker, PAGE, parseReportReason, RATE_LIMITS, REPLY_PAGE,
  safeImageUrl,
} from './domain/rules';
import type { MediaService } from './media/media.service';
import { MediaAttachError, type Author, type CommunityRepository, type FeedQuery, type MediaRecord, type PostRecord } from './repository';

export type CommunityErrorCode = 'VALIDATION_ERROR' | 'NOT_FOUND' | 'FORBIDDEN' | 'RATE_LIMITED' | 'UNAVAILABLE';

/** An expected failure of a community action; the HTTP layer maps `code` to a status. */
export class CommunityError extends Error {
  constructor(readonly code: CommunityErrorCode, message: string, /** Per-field messages for VALIDATION_ERROR. */ readonly fields?: Record<string, string>) {
    super(message);
    this.name = 'CommunityError';
  }
}

export const invalid = (field: string, message: string) => new CommunityError('VALIDATION_ERROR', message, { [field]: message });
export const notFound = (what: 'Post' | 'Comment' | 'User' | 'Media') => new CommunityError('NOT_FOUND', `${what} not found.`);

/** Checks a symbol against the market data in the Elysia API. Throws when that cannot be reached. */
export interface InstrumentResolver {
  resolve(symbol: string, exchange?: string): Promise<{ exchange: string; symbol: string } | null>;
}

/** The person making the request and the public origin their media links should use. */
export type Viewer = { id: string; publicBaseUrl: string };

export type AuthorView = { id: string; username: string | null; displayName: string; avatarUrl: string | null; verified: boolean };

export type MediaView = {
  id: string;
  kind: 'image' | 'video';
  status: 'processing' | 'ready' | 'failed';
  /** The image, or the video's HLS master playlist. Null until a video is ready. */
  url: string | null;
  /** A frame of the video to show before it plays. */
  posterUrl: string | null;
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  /** 0–100 while a video is being encoded. */
  progress: number;
  error: string | null;
};

export type PostView = {
  id: string;
  content: string;
  /** The first attached image (older app builds show only this). */
  imageUrl: string | null;
  media: MediaView[];
  symbol: string | null;
  exchange: string | null;
  likeCount: number;
  /** Direct replies. `commentCount` is the same number under the name older app builds read. */
  replyCount: number;
  commentCount: number;
  createdAt: string;
  editedAt: string | null;
  liked: boolean;
  bookmarked: boolean;
  following: boolean;
  isEditorsPick: boolean;
  isOwn: boolean;
  /** Hidden by moderation; only the author still sees it. */
  hidden: boolean;
  /** A video is still being encoded (or failed); only the author sees the post until it is ready. */
  pending: boolean;
  parentId: string | null;
  rootId: string | null;
  replyTo: { id: string; username: string | null; displayName: string } | null;
  author: AuthorView;
};

export type CommentView = { id: string; postId: string; content: string; parentId: string | null; createdAt: string; isOwn: boolean; author: AuthorView };

export type FeedTab = FeedQuery['tab'];
export const FEED_TABS = ['foryou', 'editors', 'following', 'saved'] as const satisfies readonly FeedTab[];
export const PROFILE_KINDS = ['posts', 'replies', 'media'] as const;

const HOUR_MS = 3_600_000;

export type CreatePostInput = {
  content?: string | null;
  symbol?: string | null;
  exchange?: string | null;
  /** Legacy: one image as a base64 data URL. */
  image?: string | null;
  mediaIds?: string[] | null;
  parentId?: string | null;
};

export class CommunityService {
  constructor(private readonly deps: {
    repo: CommunityRepository;
    media: MediaService;
    instruments: InstrumentResolver;
    /** Path the public gateway serves media under, e.g. /api/v1/community-media. */
    publicMediaPath: string;
    imageMaxBytes: number;
    now?: () => number;
  }) {}

  private get repo() { return this.deps.repo; }
  private now() { return (this.deps.now ?? Date.now)(); }

  // --- Views ---------------------------------------------------------------------------------

  private author(a: Author): AuthorView {
    return { id: a.id, username: a.username, displayName: a.displayName, avatarUrl: safeImageUrl(a.avatarUrl), verified: a.verified };
  }

  mediaView(viewer: Viewer, m: MediaRecord): MediaView {
    const base = `${viewer.publicBaseUrl.replace(/\/+$/, '')}${this.deps.publicMediaPath}/${m.id}`;
    const ready = m.status === 'ready' && !!m.file;
    return {
      id: m.id, kind: m.kind, status: m.status,
      url: ready ? `${base}/${m.file}` : null,
      posterUrl: ready && m.kind === 'video' ? `${base}/poster.jpg` : null,
      width: m.width, height: m.height, durationSeconds: m.durationMs === null ? null : Math.round(m.durationMs / 100) / 10,
      progress: m.progress, error: m.error,
    };
  }

  private post(viewer: Viewer, p: PostRecord): PostView {
    // A video that failed to encode is the author's to see (and remove); for everyone else it is not there.
    const media = p.media.filter(m => m.status !== 'failed' || p.author.id === viewer.id).map(m => this.mediaView(viewer, m));
    return {
      id: p.id, content: p.body, imageUrl: media.find(m => m.kind === 'image' && m.url)?.url ?? null, media, symbol: p.symbol, exchange: p.exchange,
      likeCount: p.likeCount, replyCount: p.replyCount, commentCount: p.replyCount,
      createdAt: new Date(p.createdAt).toISOString(), editedAt: p.editedAt === null ? null : new Date(p.editedAt).toISOString(),
      liked: p.liked, bookmarked: p.bookmarked, following: p.followingAuthor, isEditorsPick: p.isEditorsPick,
      isOwn: p.author.id === viewer.id, hidden: p.hidden, pending: p.pending,
      parentId: p.parentId, rootId: p.rootId, replyTo: p.replyTo, author: this.author(p.author),
    };
  }

  /** A reply in the shape older app builds call a comment. `threadPostId` is the post whose comments were asked for. */
  private comment(viewer: Viewer, threadPostId: string, p: PostRecord): CommentView {
    return {
      id: p.id, postId: threadPostId, content: p.body, parentId: p.parentId === threadPostId ? null : p.parentId,
      createdAt: new Date(p.createdAt).toISOString(), isOwn: p.author.id === viewer.id, author: this.author(p.author),
    };
  }

  private cursor(raw: string | undefined) {
    if (!raw) return undefined;
    const decoded = decodeCursor(raw);
    if (!decoded) throw invalid('cursor', 'Invalid cursor.');
    return decoded;
  }

  private page<T extends { sortAt: number; id: string }>(rows: T[], limit: number) {
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    return { items, nextCursor: rows.length > limit && last ? encodeCursor({ at: last.sortAt, id: last.id }) : null };
  }

  private visiblePost(viewerId: string, postId: string): PostRecord {
    const post = isUuid(postId) ? this.repo.findPost(viewerId, postId) : null;
    if (!post) throw notFound('Post');
    return post;
  }

  // --- Feeds ---------------------------------------------------------------------------------

  /**
   * Newest first. `tab` picks the feed; `authorId` narrows it to one person (with `kind`: their
   * posts, replies or media), `symbol` (+ optional `exchange`) to posts about one instrument.
   */
  async feed(viewer: Viewer, input: { tab?: FeedTab; cursor?: string; limit?: number; authorId?: string; kind?: FeedQuery['kind']; symbol?: string; exchange?: string }) {
    const limit = Math.min(Math.max(1, input.limit ?? PAGE.default), PAGE.max);
    if (input.authorId !== undefined && !isUuid(input.authorId)) throw invalid('author', 'Invalid user id.');
    let instrument: FeedQuery['instrument'];
    if (input.symbol) {
      const symbol = normalizeTicker(input.symbol);
      if (!symbol) throw invalid('symbol', 'Invalid symbol.');
      // An unknown instrument simply has no posts, and reading a feed must not depend on the market
      // service being up: resolve only to learn the exchange, and fall back to what was asked.
      const resolved = await this.deps.instruments.resolve(symbol, input.exchange).catch(() => null);
      instrument = resolved ?? { exchange: input.exchange?.trim().toUpperCase() || '-', symbol };
    }
    const rows = this.repo.feed({
      viewerId: viewer.id, tab: input.tab ?? 'foryou', authorId: input.authorId, kind: input.kind, instrument, before: this.cursor(input.cursor), limit: limit + 1,
    });
    const { items, nextCursor } = this.page(rows, limit);
    return { posts: items.map(p => this.post(viewer, p)), nextCursor };
  }

  // --- Posts ---------------------------------------------------------------------------------

  /** A new post, or a reply when `parentId` is given. */
  async createPost(viewer: Viewer, input: CreatePostInput): Promise<PostView> {
    const mediaIds = [...new Set(input.mediaIds ?? [])];
    if (mediaIds.some(id => !isUuid(id))) throw invalid('mediaIds', 'Invalid attachment.');
    if (mediaIds.length + (input.image ? 1 : 0) > LIMITS.mediaPerPost) throw invalid('mediaIds', `A post can have up to ${LIMITS.mediaPerPost} photos or videos.`);
    const hasMedia = mediaIds.length > 0 || !!input.image;

    const isReply = !!input.parentId;
    const body = checkBody(input.content ?? '', isReply ? LIMITS.replyBody : LIMITS.postBody, isReply ? 'Reply' : 'Post', hasMedia);
    if (!body.ok) throw invalid('content', body.message);

    let parent: PostRecord | null = null;
    if (input.parentId) {
      parent = isUuid(input.parentId) ? this.repo.findPost(viewer.id, input.parentId) : null;
      if (!parent) throw invalid('parentId', 'The post you are replying to no longer exists.');
    }

    // Attachments must be the author's own uploads, not yet used, at most one video.
    const attachments = mediaIds.map(id => this.repo.media(id));
    if (attachments.some(m => !m || m.ownerId !== viewer.id || m.postId !== null)) throw invalid('mediaIds', 'An attachment is missing. Upload it again.');
    if (attachments.some(m => m!.status === 'failed')) throw invalid('mediaIds', 'A video could not be processed. Remove it and try again.');
    if (attachments.filter(m => m!.kind === 'video').length > LIMITS.videosPerPost) throw invalid('mediaIds', 'A post can have one video.');

    let instrument: { exchange: string; symbol: string } | null = null;
    if (input.symbol?.trim()) {
      const symbol = normalizeTicker(input.symbol);
      if (symbol) {
        try {
          instrument = await this.deps.instruments.resolve(symbol, input.exchange?.trim() || undefined);
        } catch {
          throw new CommunityError('UNAVAILABLE', "The symbol can't be checked right now. Try again in a moment, or post without it.");
        }
      }
      if (!instrument) throw invalid('symbol', `Unknown or inactive symbol "${input.symbol.trim()}".`);
    }

    if (!this.repo.isSystemUser(viewer.id)) {
      const since = this.now() - HOUR_MS;
      const limit = isReply ? RATE_LIMITS.repliesPerHour : RATE_LIMITS.postsPerHour;
      if (this.repo.countPostsSince(viewer.id, since, isReply) >= limit) {
        throw new CommunityError('RATE_LIMITED', `You can publish up to ${limit} ${isReply ? 'replies' : 'posts'} an hour. Try again later.`);
      }
    }

    // The legacy inline image is stored only now, after every other check has passed.
    let inlineImageId: string | null = null;
    if (input.image) {
      const decoded = decodeImageDataUrl(input.image, this.deps.imageMaxBytes);
      if (!decoded.ok) throw invalid('image', decoded.message);
      inlineImageId = (await this.deps.media.ingestImageBytes(viewer.id, decoded.bytes)).id;
    }

    let id: string;
    try {
      id = this.repo.createPost({
        authorId: viewer.id, parentId: parent?.id ?? null, rootId: parent ? (parent.rootId ?? parent.id) : null, body: body.text,
        exchange: instrument?.exchange ?? null, symbol: instrument?.symbol ?? null, mediaIds: [...(inlineImageId ? [inlineImageId] : []), ...mediaIds],
      });
    } catch (error) {
      if (inlineImageId) await this.deps.media.discard(viewer.id, inlineImageId);
      // Two requests raced to attach the same upload.
      if (error instanceof MediaAttachError) throw invalid('mediaIds', 'An attachment is missing. Upload it again.');
      throw error;
    }
    return this.post(viewer, this.repo.findPost(viewer.id, id)!);
  }

  /** The post with its first page of comments, as older app builds read it. */
  getPost(viewer: Viewer, postId: string) {
    const post = this.visiblePost(viewer.id, postId);
    return { post: this.post(viewer, post), ...this.listComments(viewer, post, {}) };
  }

  /** A post in context: the posts it replies to (top-level first) and its direct replies, oldest first. */
  thread(viewer: Viewer, postId: string, input: { cursor?: string; limit?: number }) {
    const post = this.visiblePost(viewer.id, postId);
    return {
      post: this.post(viewer, post),
      ancestors: this.repo.ancestors(viewer.id, post).map(p => this.post(viewer, p)),
      ...this.listReplies(viewer, post.id, input),
    };
  }

  replies(viewer: Viewer, postId: string, input: { cursor?: string; limit?: number }) {
    return this.listReplies(viewer, this.visiblePost(viewer.id, postId).id, input);
  }

  private listReplies(viewer: Viewer, postId: string, input: { cursor?: string; limit?: number }) {
    const limit = Math.min(Math.max(1, input.limit ?? REPLY_PAGE.default), REPLY_PAGE.max);
    const { items, nextCursor } = this.page(this.repo.replies(viewer.id, postId, this.cursor(input.cursor), limit + 1), limit);
    return { replies: items.map(p => this.post(viewer, p)), nextCursor };
  }

  comments(viewer: Viewer, postId: string, input: { cursor?: string; limit?: number }) {
    return this.listComments(viewer, this.visiblePost(viewer.id, postId), input);
  }

  /** Every reply under a top-level post as a flat list (direct replies only for a reply). */
  private listComments(viewer: Viewer, post: PostRecord, input: { cursor?: string; limit?: number }) {
    const limit = Math.min(Math.max(1, input.limit ?? 100), REPLY_PAGE.max);
    const after = this.cursor(input.cursor);
    const rows = post.parentId === null ? this.repo.threadReplies(viewer.id, post.id, after, limit + 1) : this.repo.replies(viewer.id, post.id, after, limit + 1);
    const { items, nextCursor } = this.page(rows, limit);
    return { comments: items.map(p => this.comment(viewer, post.id, p)), nextCommentCursor: nextCursor };
  }

  editPost(viewer: Viewer, postId: string, content: string): PostView {
    const post = this.visiblePost(viewer.id, postId);
    if (post.author.id !== viewer.id) throw new CommunityError('FORBIDDEN', 'You can only edit your own posts.');
    const body = checkBody(content, post.parentId ? LIMITS.replyBody : LIMITS.postBody, post.parentId ? 'Reply' : 'Post', post.media.length > 0);
    if (!body.ok) throw invalid('content', body.message);
    this.repo.editPost(viewer.id, post.id, body.text);
    return this.post(viewer, this.repo.findPost(viewer.id, post.id)!);
  }

  async deletePost(viewer: Viewer, postId: string): Promise<void> {
    const post = this.visiblePost(viewer.id, postId);
    if (post.author.id !== viewer.id) throw new CommunityError('FORBIDDEN', 'You can only delete your own posts.');
    await this.deps.media.removeFiles(this.repo.deletePost(post.id));
  }

  // --- Interactions --------------------------------------------------------------------------

  setLike(viewer: Viewer, postId: string, liked: boolean) {
    const post = this.visiblePost(viewer.id, postId);
    return { liked, likeCount: this.repo.setLike(viewer.id, post.id, liked) };
  }

  setBookmark(viewer: Viewer, postId: string, bookmarked: boolean) {
    const post = this.visiblePost(viewer.id, postId);
    this.repo.setBookmark(viewer.id, post.id, bookmarked);
    return { bookmarked };
  }

  setFollow(viewer: Viewer, userId: string, following: boolean) {
    if (!isUuid(userId)) throw notFound('User');
    if (userId === viewer.id) throw invalid('userId', "You can't follow yourself.");
    // Unfollowing always works, so a follow of a since-deleted account can be removed.
    if (following && !this.repo.isActiveUser(userId)) throw notFound('User');
    this.repo.setFollow(viewer.id, userId, following);
    return { following };
  }

  /** Older app builds: a comment is a reply to the post, or to another comment of that post. */
  async addComment(viewer: Viewer, postId: string, input: { content: string; parentId?: string | null }): Promise<CommentView> {
    const post = this.visiblePost(viewer.id, postId);
    let parentId = post.id;
    if (input.parentId) {
      const parent = isUuid(input.parentId) ? this.repo.findPost(viewer.id, input.parentId) : null;
      if (!parent || (parent.rootId ?? parent.id) !== (post.rootId ?? post.id) || parent.id === post.id) {
        throw invalid('parentId', 'You can only reply to a comment on this post.');
      }
      parentId = parent.id;
    }
    const body = checkBody(input.content, LIMITS.replyBody, 'Comment');
    if (!body.ok) throw invalid('content', body.message);
    const reply = await this.createPost(viewer, { content: body.text, parentId });
    return { id: reply.id, postId: post.id, content: reply.content, parentId: parentId === post.id ? null : parentId, createdAt: reply.createdAt, isOwn: true, author: reply.author };
  }

  /** A reply's author, or the author of the post it is under, may delete it; replies to it go with it. */
  async deleteComment(viewer: Viewer, commentId: string): Promise<void> {
    const reply = isUuid(commentId) ? this.repo.findPost(viewer.id, commentId) : null;
    if (!reply || reply.parentId === null) throw notFound('Comment');
    const root = this.repo.findPost(viewer.id, reply.rootId ?? reply.parentId);
    if (reply.author.id !== viewer.id && root?.author.id !== viewer.id) {
      throw new CommunityError('FORBIDDEN', 'You can only delete your own comments or comments on your posts.');
    }
    await this.deps.media.removeFiles(this.repo.deletePost(reply.id));
  }

  report(viewer: Viewer, postId: string, input: { reason: string; details?: string | null }) {
    const post = this.visiblePost(viewer.id, postId);
    if (post.author.id === viewer.id) throw invalid('postId', "You can't report your own post.");
    const parsed = parseReportReason(input.reason);
    const details = input.details?.trim().slice(0, LIMITS.reportDetails) || parsed.details;
    this.repo.report({ postId: post.id, reporterId: viewer.id, reason: parsed.reason, details, hideAt: AUTO_HIDE_REPORTS });
    return { ok: true as const, message: 'Report submitted for moderation review.' };
  }

  // --- People --------------------------------------------------------------------------------

  user(viewer: Viewer, userId: string) {
    const summary = isUuid(userId) ? this.repo.userSummary(viewer.id, userId) : null;
    if (!summary) throw notFound('User');
    return {
      user: { ...this.author(summary.author), isOwn: summary.author.id === viewer.id },
      postCount: summary.postCount, followerCount: summary.followerCount, followingCount: summary.followingCount, following: summary.following,
    };
  }

  // --- Media ---------------------------------------------------------------------------------

  /** State of one of the viewer's own uploads (the composer polls this while a video is encoded). */
  mediaStatus(viewer: Viewer, mediaId: string): MediaView {
    const media = isUuid(mediaId) ? this.repo.media(mediaId) : null;
    if (!media || media.ownerId !== viewer.id) throw notFound('Media');
    return this.mediaView(viewer, media);
  }

  async discardMedia(viewer: Viewer, mediaId: string): Promise<void> {
    if (!isUuid(mediaId) || !(await this.deps.media.discard(viewer.id, mediaId))) throw notFound('Media');
  }
}
