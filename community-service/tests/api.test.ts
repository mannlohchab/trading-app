import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { AUTO_HIDE_REPORTS, RATE_LIMITS } from '../src/domain/rules';
import { SYSTEM_USER } from '../src/research/daily-research';
import { createTestService, publish, SECRET, user, type TestService } from './helpers';

let t: TestService;
const asha = user('Asha Trader', 'asha');
const ravi = user('Ravi Analyst', 'ravi');
let a: ReturnType<TestService['as']>;
let r: ReturnType<TestService['as']>;

beforeAll(async () => {
  t = await createTestService();
  a = t.as(asha);
  r = t.as(ravi);
});
afterAll(() => t.close());

/** A fresh person, so hourly limits and feeds of other tests don't matter. */
const someone = (name = 'Guest') => t.as(user(`${name} ${Math.random().toString(36).slice(2, 8)}`));

describe('access', () => {
  test('health is open and reports the video pipeline', async () => {
    const res = await t.request('GET', '/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, service: 'tradinggurukul-community', encoding: 0 });
  });

  test('the API only answers the gateway: the shared secret is required', async () => {
    expect((await t.request('GET', '/v1/feed')).status).toBe(401);
    expect((await t.request('GET', '/v1/feed', { headers: { 'x-internal-secret': 'wrong', 'x-user-id': asha.id } })).status).toBe(401);
    expect((await t.request('POST', '/internal/research/run', { body: {} })).status).toBe(401);
  });

  test('a request without a user is the gateway’s mistake, not a login problem', async () => {
    const res = await t.request('GET', '/v1/feed', { headers: { 'x-internal-secret': SECRET } });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('BAD_GATEWAY_REQUEST');
    expect((await t.request('GET', '/v1/feed', { headers: { 'x-internal-secret': SECRET, 'x-user-id': 'not-a-uuid' } })).status).toBe(400);
  });

  test('unknown paths are 404 JSON', async () => {
    const res = await t.request('GET', '/nope');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Not found' });
  });
});

describe('posts', () => {
  test('publishing a finding tagged with a pair in any spelling', async () => {
    const post = await publish(a, { content: '  BTC reclaimed the 200-day MA.\r\nWatching 75k.  ', symbol: 'btc/usdt' });
    expect(post).toMatchObject({
      content: 'BTC reclaimed the 200-day MA.\nWatching 75k.', symbol: 'BTCUSDT', exchange: 'BINANCE',
      likeCount: 0, commentCount: 0, replyCount: 0, liked: false, bookmarked: false, following: false, isOwn: true, isEditorsPick: false,
      imageUrl: null, media: [], hidden: false, pending: false, parentId: null, rootId: null, replyTo: null,
      author: { id: asha.id, username: 'asha', displayName: 'Asha Trader', avatarUrl: null, verified: false },
    });
    expect(new Date(post.createdAt).getTime()).toBeGreaterThanOrEqual(t.clock.now());
  });

  test('validation errors name the field', async () => {
    expect((await a.post('/posts', { content: '   ' })).body).toEqual({ error: 'Some fields are invalid.', code: 'VALIDATION_ERROR', fields: { content: "Post can't be empty." } });
    expect((await a.post('/posts', { content: 'x'.repeat(5001) })).body.fields.content).toContain('5000');
    expect((await a.post('/posts', { content: 'hi', symbol: 'NOPEUSDT' })).body.fields.symbol).toContain('Unknown');
    expect((await a.post('/posts', { content: 'hi', symbol: 'BTCUSDT', exchange: 'FX' })).body.fields.symbol).toContain('Unknown');
    expect((await a.post('/posts', { content: 42 })).body.fields.content).toBeDefined();
    expect((await a.post('/posts', { content: 'hi', mediaIds: ['nope'] })).body.fields.mediaIds).toBe('Invalid attachment.');
    expect((await a.post('/posts', { content: 'hi', mediaIds: ['00000000-0000-4000-8000-00000000dead'] })).body.fields.mediaIds).toContain('missing');
  });

  test('a body that is not JSON is a 400, an oversized one a 413', async () => {
    const headers = { 'x-internal-secret': SECRET, 'x-user-id': asha.id, 'Content-Type': 'application/json' };
    const bad = await t.request('POST', '/v1/posts', { headers, body: '{nope' });
    expect([bad.status, bad.body.code]).toEqual([400, 'INVALID_JSON']);
    const big = await t.request('PATCH', '/v1/posts/00000000-0000-4000-8000-000000000000', { headers, body: JSON.stringify({ content: 'x'.repeat(70_000) }) });
    expect([big.status, big.body.code]).toEqual([413, 'PAYLOAD_TOO_LARGE']);
  });

  test('when the market service is down, a tagged post is refused with 503 and an untagged one still goes out', async () => {
    t.market.down = true;
    try {
      const res = await a.post('/posts', { content: 'tagged', symbol: 'ETHUSDT' });
      expect([res.status, res.body.code]).toEqual([503, 'UNAVAILABLE']);
      expect((await a.post('/posts', { content: 'untagged while the market service is down' })).status).toBe(201);
      // Reading a feed by symbol never depends on it.
      expect((await a.get('/feed?symbol=BTCUSDT&exchange=BINANCE')).status).toBe(200);
    } finally {
      t.market.down = false;
    }
  });

  test('only the author can edit or delete', async () => {
    const post = await publish(a, { content: 'ETH looks weak' });
    expect((await r.patch(`/posts/${post.id}`, { content: 'hacked' })).status).toBe(403);
    expect((await r.delete(`/posts/${post.id}`)).status).toBe(403);
    t.clock.advance(1000);
    const edited = await a.patch(`/posts/${post.id}`, { content: 'ETH looks weak below 2k' });
    expect(edited.body.post).toMatchObject({ content: 'ETH looks weak below 2k' });
    expect(edited.body.post.editedAt).not.toBeNull();
    expect((await a.patch(`/posts/${post.id}`, { content: ' ' })).body.fields.content).toContain('empty');
    expect((await a.delete(`/posts/${post.id}`)).status).toBe(204);
    expect((await a.get(`/posts/${post.id}`)).status).toBe(404);
  });

  test('unknown ids are 404, not 500', async () => {
    expect((await a.get('/posts/not-a-uuid')).status).toBe(404);
    expect((await a.get('/posts/not-a-uuid/thread')).status).toBe(404);
    expect((await a.put('/posts/00000000-0000-4000-8000-000000000000/like')).status).toBe(404);
    expect((await a.delete('/comments/00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await a.get('/users/00000000-0000-4000-8000-000000000000')).status).toBe(404);
  });

  test('at most ten posts an hour; the window slides', async () => {
    const guest = someone('Chatty');
    for (let i = 0; i < RATE_LIMITS.postsPerHour; i++) await publish(guest, { content: `post ${i}` });
    const blocked = await guest.post('/posts', { content: 'one too many' });
    expect([blocked.status, blocked.body.code]).toEqual([429, 'RATE_LIMITED']);
    t.clock.advance(61 * 60_000);
    expect((await guest.post('/posts', { content: 'an hour later' })).status).toBe(201);
  });
});

describe('interactions', () => {
  test('likes are idempotent and counted by the database', async () => {
    const post = await publish(a, { content: 'SOL breakout?' });
    expect((await r.put(`/posts/${post.id}/like`)).body).toEqual({ liked: true, likeCount: 1 });
    expect((await r.put(`/posts/${post.id}/like`)).body).toEqual({ liked: true, likeCount: 1 });
    expect((await a.put(`/posts/${post.id}/like`)).body).toEqual({ liked: true, likeCount: 2 });
    expect((await r.delete(`/posts/${post.id}/like`)).body).toEqual({ liked: false, likeCount: 1 });
    expect((await r.delete(`/posts/${post.id}/like`)).body).toEqual({ liked: false, likeCount: 1 });
    expect((await a.get(`/posts/${post.id}`)).body.post).toMatchObject({ liked: true, likeCount: 1 });
    expect((await r.get(`/posts/${post.id}`)).body.post).toMatchObject({ liked: false, likeCount: 1 });
  });

  test('saved posts are a feed of their own, most recently saved first', async () => {
    const first = await publish(a, { content: 'save me first' });
    const second = await publish(a, { content: 'save me second' });
    const guest = someone();
    expect((await guest.put(`/posts/${second.id}/bookmark`)).body).toEqual({ bookmarked: true });
    expect((await guest.put(`/posts/${first.id}/bookmark`)).body).toEqual({ bookmarked: true });
    const saved = await guest.get('/feed?tab=saved');
    expect(saved.body.posts.map((p: any) => p.id)).toEqual([first.id, second.id]);
    expect(saved.body.posts.every((p: any) => p.bookmarked)).toBe(true);
    await guest.delete(`/posts/${first.id}/bookmark`);
    expect((await guest.get('/feed?tab=saved')).body.posts.map((p: any) => p.id)).toEqual([second.id]);
  });

  test('following: the feed of people you follow, and the counts on their profile', async () => {
    const lead = someone('Lead');
    const fan = someone('Fan');
    const post = await publish(lead, { content: 'follow me for levels' });
    expect((await fan.get('/feed?tab=following')).body.posts).toEqual([]);
    expect((await fan.put(`/users/${lead.who.id}/follow`)).body).toEqual({ following: true });
    expect((await fan.put(`/users/${lead.who.id}/follow`)).body).toEqual({ following: true });
    const feed = await fan.get('/feed?tab=following');
    expect(feed.body.posts.map((p: any) => p.id)).toEqual([post.id]);
    expect(feed.body.posts[0].following).toBe(true);

    expect((await fan.get(`/users/${lead.who.id}`)).body).toMatchObject({
      user: { id: lead.who.id, displayName: lead.who.name, isOwn: false, verified: false }, postCount: 1, followerCount: 1, followingCount: 0, following: true,
    });
    expect((await fan.get(`/users/${fan.who.id}`)).body).toMatchObject({ user: { isOwn: true }, followingCount: 1, followerCount: 0 });

    expect((await fan.delete(`/users/${lead.who.id}/follow`)).body).toEqual({ following: false });
    expect((await fan.get('/feed?tab=following')).body.posts).toEqual([]);
    expect((await fan.put(`/users/${fan.who.id}/follow`)).body.fields.userId).toContain("can't follow yourself");
    expect((await fan.put('/users/00000000-0000-4000-8000-00000000beef/follow')).status).toBe(404);
  });

  test('anyone can follow tradinggurukul.ai, the verified first account', async () => {
    const guest = someone();
    expect((await guest.put(`/users/${SYSTEM_USER.id}/follow`)).body).toEqual({ following: true });
    expect((await guest.get(`/users/${SYSTEM_USER.id}`)).body).toMatchObject({
      user: { username: 'tradinggurukul.ai', displayName: 'TradingGurukul AI', verified: true, avatarUrl: '/brand/tradinggurukul-logo.png' }, following: true,
    });
    const feed = await guest.get('/feed?tab=following');
    expect(feed.body.posts[0]).toMatchObject({ author: { username: 'tradinggurukul.ai', verified: true }, isEditorsPick: true });
    expect(feed.body.posts[0].content).toStartWith('Welcome to the TradingGurukul community.');
  });
});

describe('threads', () => {
  test('a reply is a post under another post; replies nest and each level counts its own', async () => {
    const post = await publish(a, { content: 'Where does BTC close this week?' });
    const reply = await publish(r, { content: 'Above 80k.', parentId: post.id });
    expect(reply).toMatchObject({ parentId: post.id, rootId: post.id, replyTo: { id: asha.id, username: 'asha', displayName: 'Asha Trader' }, isOwn: true });
    const nested = await publish(a, { content: 'Bold. Why?', parentId: reply.id });
    expect(nested).toMatchObject({ parentId: reply.id, rootId: post.id, replyTo: { id: ravi.id } });
    const second = await publish(a, { content: 'Adding my own level: 78.4k.', parentId: post.id });

    const thread = await a.get(`/posts/${post.id}/thread`);
    expect(thread.status).toBe(200);
    expect(thread.body.post).toMatchObject({ id: post.id, replyCount: 2, commentCount: 2 });
    expect(thread.body.ancestors).toEqual([]);
    expect(thread.body.replies.map((p: any) => p.id)).toEqual([reply.id, second.id]);
    expect(thread.body.replies[0]).toMatchObject({ replyCount: 1 });
    expect(thread.body.nextCursor).toBeNull();

    // Opening the nested reply shows the chain above it, top-level post first.
    const deep = await r.get(`/posts/${nested.id}/thread`);
    expect(deep.body.ancestors.map((p: any) => p.id)).toEqual([post.id, reply.id]);
    expect(deep.body.replies).toEqual([]);

    // Replies never appear in the main feed.
    const feed = await a.get('/feed?limit=50');
    expect(feed.body.posts.some((p: any) => p.parentId !== null)).toBe(false);
  });

  test('replies page oldest first', async () => {
    const post = await publish(a, { content: 'Count with me' });
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await publish(r, { content: `reply ${i}`, parentId: post.id })).id);
    const first = await a.get(`/posts/${post.id}/replies?limit=2`);
    expect(first.body.replies.map((p: any) => p.id)).toEqual(ids.slice(0, 2));
    const second = await a.get(`/posts/${post.id}/replies?limit=2&cursor=${first.body.nextCursor}`);
    expect(second.body.replies.map((p: any) => p.id)).toEqual(ids.slice(2, 4));
    const third = await a.get(`/posts/${post.id}/replies?limit=2&cursor=${second.body.nextCursor}`);
    expect(third.body.replies.map((p: any) => p.id)).toEqual(ids.slice(4));
    expect(third.body.nextCursor).toBeNull();
    expect((await a.get(`/posts/${post.id}/replies?cursor=garbage`)).body.fields.cursor).toBe('Invalid cursor.');
  });

  test('replying to a post that is gone is a validation error', async () => {
    const post = await publish(a, { content: 'soon gone' });
    await a.delete(`/posts/${post.id}`);
    expect((await r.post('/posts', { content: 'too late', parentId: post.id })).body.fields.parentId).toContain('no longer exists');
  });

  test('deleting a post removes its whole thread and fixes the parent’s count', async () => {
    const post = await publish(a, { content: 'root' });
    const reply = await publish(r, { content: 'reply', parentId: post.id });
    const nested = await publish(a, { content: 'nested', parentId: reply.id });
    expect((await r.delete(`/posts/${reply.id}`)).status).toBe(204);
    expect((await a.get(`/posts/${nested.id}`)).status).toBe(404);
    expect((await a.get(`/posts/${post.id}`)).body.post.replyCount).toBe(0);
  });

  test('a profile lists posts, replies and media separately', async () => {
    const author = someone('Profile');
    const post = await publish(author, { content: 'my post' });
    const other = await publish(a, { content: 'someone else' });
    const reply = await publish(author, { content: 'my reply', parentId: other.id });
    const id = author.who.id;
    expect((await a.get(`/feed?author=${id}`)).body.posts.map((p: any) => p.id)).toEqual([post.id]);
    expect((await a.get(`/feed?author=${id}&kind=replies`)).body.posts.map((p: any) => p.id)).toEqual([reply.id]);
    expect((await a.get(`/feed?author=${id}&kind=replies`)).body.posts[0].replyTo).toMatchObject({ id: asha.id });
    expect((await a.get(`/feed?author=${id}&kind=media`)).body.posts).toEqual([]);
    expect((await a.get('/feed?author=nope')).body.fields.author).toBe('Invalid user id.');
  });
});

describe('comments, as older app builds call replies', () => {
  test('comments and replies to comments, flat and oldest first', async () => {
    const post = await publish(a, { content: 'Thoughts on ETH?' });
    const first = await r.post(`/posts/${post.id}/comments`, { content: 'Range-bound until 2.4k breaks.' });
    expect(first.status).toBe(201);
    expect(first.body.comment).toMatchObject({ postId: post.id, parentId: null, content: 'Range-bound until 2.4k breaks.', isOwn: true, author: { id: ravi.id } });
    const answer = await a.post(`/posts/${post.id}/comments`, { content: 'Agreed.', parentId: first.body.comment.id });
    expect(answer.body.comment).toMatchObject({ parentId: first.body.comment.id });

    const page = await a.get(`/posts/${post.id}`);
    expect(page.body.post.commentCount).toBe(1);
    expect(page.body.comments.map((c: any) => [c.content, c.parentId])).toEqual([['Range-bound until 2.4k breaks.', null], ['Agreed.', first.body.comment.id]]);
    expect(page.body.nextCommentCursor).toBeNull();
    expect((await a.get(`/posts/${post.id}/comments?limit=1`)).body.nextCommentCursor).not.toBeNull();

    expect((await r.post(`/posts/${post.id}/comments`, { content: ' ' })).body.fields.content).toBe("Comment can't be empty.");
    const elsewhere = await publish(a, { content: 'another post' });
    expect((await r.post(`/posts/${elsewhere.id}/comments`, { content: 'x', parentId: first.body.comment.id })).body.fields.parentId).toContain('this post');
  });

  test('a comment can be deleted by its author or by the post’s author, nobody else', async () => {
    const post = await publish(a, { content: 'moderate my thread' });
    const mine = (await r.post(`/posts/${post.id}/comments`, { content: 'by ravi' })).body.comment;
    const guest = someone();
    expect((await guest.delete(`/comments/${mine.id}`)).status).toBe(403);
    expect((await a.delete(`/comments/${mine.id}`)).status).toBe(204);
    const again = (await r.post(`/posts/${post.id}/comments`, { content: 'by ravi again' })).body.comment;
    expect((await r.delete(`/comments/${again.id}`)).status).toBe(204);
    expect((await a.get(`/posts/${post.id}`)).body.comments).toEqual([]);
    // A top-level post is not a comment.
    expect((await a.delete(`/comments/${post.id}`)).status).toBe(404);
  });
});

describe('feeds', () => {
  test('newest first, paged by cursor without gaps or repeats', async () => {
    const author = someone('Pager');
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.unshift((await publish(author, { content: `page ${i}` })).id);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: any = await a.get(`/feed?author=${author.who.id}&limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      seen.push(...page.body.posts.map((p: any) => p.id));
      cursor = page.body.nextCursor;
    } while (cursor);
    expect(seen).toEqual(ids);
  });

  test('by symbol, and editors’ picks set through the internal API', async () => {
    const author = someone('Tagger');
    const eur = await publish(author, { content: 'EURUSD into ECB', symbol: 'eur/usd' });
    expect(eur).toMatchObject({ symbol: 'EURUSD', exchange: 'FX' });
    const bySymbol = await a.get('/feed?symbol=EURUSD');
    expect(bySymbol.body.posts.map((p: any) => p.id)).toContain(eur.id);
    expect(bySymbol.body.posts.every((p: any) => p.symbol === 'EURUSD')).toBe(true);
    expect((await a.get('/feed?symbol=DOGEUSDT')).body.posts).toEqual([]);
    expect((await a.get('/feed?symbol=!')).body.fields.symbol).toBe('Invalid symbol.');

    expect((await t.internal('PUT', `/posts/${eur.id}/editors-pick`)).body).toEqual({ isEditorsPick: true });
    expect((await a.get('/feed?tab=editors')).body.posts.map((p: any) => p.id)).toContain(eur.id);
    expect((await t.internal('DELETE', `/posts/${eur.id}/editors-pick`)).status).toBe(200);
    expect((await a.get('/feed?tab=editors')).body.posts.map((p: any) => p.id)).not.toContain(eur.id);
  });

  test('bad query values are refused', async () => {
    expect((await a.get('/feed?tab=trending')).status).toBe(400);
    expect((await a.get('/feed?limit=0')).status).toBe(400);
    expect((await a.get('/feed?limit=51')).status).toBe(400);
    expect((await a.get('/feed?cursor=garbage')).body.fields.cursor).toBe('Invalid cursor.');
  });
});

describe('moderation', () => {
  test(`a post reported by ${AUTO_HIDE_REPORTS} people is hidden from everyone but its author`, async () => {
    const author = someone('Spammer');
    const post = await publish(author, { content: 'Guaranteed 100x, DM me' });
    expect((await author.post(`/posts/${post.id}/report`, { reason: 'spam' })).body.fields.postId).toContain("can't report your own");
    const witness = someone('Witness');
    for (let i = 0; i < AUTO_HIDE_REPORTS - 1; i++) {
      const res = await someone('Reporter').post(`/posts/${post.id}/report`, { reason: 'Spam' });
      expect([res.status, res.body.ok]).toEqual([201, true]);
    }
    // The same person reporting twice counts once.
    const repeat = someone('Repeat');
    await repeat.post(`/posts/${post.id}/report`, { reason: 'SPAM' });
    expect((await witness.get(`/posts/${post.id}`)).status).toBe(404);
    expect((await witness.get(`/feed?author=${author.who.id}`)).body.posts).toEqual([]);
    expect((await author.get(`/posts/${post.id}`)).body.post).toMatchObject({ hidden: true, isOwn: true });
    expect((await witness.put(`/posts/${post.id}/like`)).status).toBe(404);
  });

  test('a moderator can show a hidden post again; its reports are closed and the count starts over', async () => {
    const author = someone('Accused');
    const post = await publish(author, { content: 'An unpopular but honest view' });
    for (let i = 0; i < AUTO_HIDE_REPORTS; i++) await someone('Reporter').post(`/posts/${post.id}/report`, { reason: 'OTHER', details: 'disagree' });
    const witness = someone('Witness');
    expect((await witness.get(`/posts/${post.id}`)).status).toBe(404);

    expect((await t.request('POST', `/internal/posts/${post.id}/unhide`)).status).toBe(401);
    expect((await t.internal('POST', `/posts/${post.id}/unhide`)).body).toEqual({ hidden: false });
    expect((await witness.get(`/posts/${post.id}`)).body.post).toMatchObject({ id: post.id, hidden: false });
    // One more report does not hide it again: the earlier ones were closed.
    await someone('Late reporter').post(`/posts/${post.id}/report`, { reason: 'SPAM' });
    expect((await witness.get(`/posts/${post.id}`)).status).toBe(200);
    expect((await t.internal('POST', '/posts/aaaaaaaa-0000-4000-8000-999999999999/unhide')).status).toBe(404);
  });

  test('reports alone never hide a tradinggurukul.ai post', async () => {
    const research = (await a.get(`/feed?author=${SYSTEM_USER.id}`)).body.posts[0];
    expect(research).toBeTruthy();
    for (let i = 0; i < AUTO_HIDE_REPORTS + 1; i++) {
      expect((await someone('Reporter').post(`/posts/${research.id}/report`, { reason: 'SPAM' })).status).toBe(201);
    }
    expect((await someone('Reader').get(`/posts/${research.id}`)).body.post).toMatchObject({ id: research.id, hidden: false });
  });

  test('a person whose account is deleted disappears with everything they did', async () => {
    const leaver = someone('Leaver');
    const host = someone('Host');
    const post = await publish(leaver, { content: 'last words' });
    const other = await publish(host, { content: 'liked by a leaver' });
    await leaver.put(`/posts/${other.id}/like`);
    await publish(leaver, { content: 'a reply that goes too', parentId: other.id });
    expect((await a.get(`/posts/${other.id}`)).body.post).toMatchObject({ likeCount: 1, replyCount: 1 });

    expect((await t.internal('DELETE', `/users/${leaver.who.id}`)).body).toEqual({ removed: true });
    expect((await a.get(`/posts/${post.id}`)).status).toBe(404);
    expect((await a.get(`/users/${leaver.who.id}`)).status).toBe(404);
    expect((await a.get(`/posts/${other.id}`)).body.post).toMatchObject({ likeCount: 0, replyCount: 0 });
    // tradinggurukul.ai cannot be removed this way.
    expect((await t.internal('DELETE', `/users/${SYSTEM_USER.id}`)).body).toEqual({ removed: false });
  });
});

describe('account deletion requests', () => {
  test('a deactivated account’s posts are hidden, and come back when it signs in again', async () => {
    const person = someone('Undecided');
    const post = await publish(person, { content: 'maybe I will stay' });
    const fan = someone('Fan');
    await fan.put(`/users/${person.who.id}/follow`);
    expect((await t.internal('POST', `/users/${person.who.id}/deactivate`)).body).toEqual({ deactivated: true });
    expect((await a.get(`/posts/${post.id}`)).status).toBe(404);
    expect((await a.get(`/users/${person.who.id}`)).status).toBe(404);
    expect((await fan.get('/feed?tab=following')).body.posts).toEqual([]);
    expect((await t.internal('POST', `/users/${SYSTEM_USER.id}/deactivate`)).body).toEqual({ deactivated: false });

    // Any signed-in request from the account (it cancelled the deletion) restores it.
    await person.get('/feed?limit=1');
    expect((await a.get(`/posts/${post.id}`)).status).toBe(200);
    expect((await fan.get('/feed?tab=following')).body.posts.map((p: any) => p.id)).toEqual([post.id]);
  });
});

describe('profiles from the gateway', () => {
  test('name, username and avatar follow what the gateway says on the next request', async () => {
    const person = user('Old Name', 'oldname');
    const post = await publish(t.as(person), { content: 'who am I' });
    expect(post.author).toMatchObject({ displayName: 'Old Name', username: 'oldname', avatarUrl: null });
    await t.as({ ...person, name: 'New Name', username: 'newname', avatar: 'https://cdn.example.com/me.png' }).get('/feed?limit=1');
    expect((await a.get(`/posts/${post.id}`)).body.post.author).toMatchObject({ displayName: 'New Name', username: 'newname', avatarUrl: 'https://cdn.example.com/me.png' });
    // A profile field that is not a web link never becomes an avatar.
    await t.as({ ...person, avatar: 'javascript:alert(1)' }).get('/feed?limit=1');
    expect((await a.get(`/posts/${post.id}`)).body.post.author.avatarUrl).toBeNull();
  });
});
