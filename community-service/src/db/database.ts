// SQLite (bun:sqlite) in WAL mode. The schema version lives in PRAGMA user_version; each entry of
// MIGRATIONS runs once, in order, inside a transaction.
import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const MIGRATIONS: string[] = [
  `
  -- Authors. Real users are mirrored from the Elysia API on each request; tradinggurukul.ai is created here.
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT,
    display_name TEXT NOT NULL,
    avatar_url TEXT,
    verified INTEGER NOT NULL DEFAULT 0,
    is_system INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  -- A reply is a post with a parent; root_id is the top-level post of its thread.
  CREATE TABLE posts (
    id TEXT PRIMARY KEY,
    author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES posts(id) ON DELETE CASCADE,
    root_id TEXT REFERENCES posts(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    exchange TEXT,
    symbol TEXT,
    like_count INTEGER NOT NULL DEFAULT 0,
    reply_count INTEGER NOT NULL DEFAULT 0,
    is_editors_pick INTEGER NOT NULL DEFAULT 0,
    hidden_at INTEGER,
    created_at INTEGER NOT NULL,
    edited_at INTEGER
  );
  CREATE INDEX posts_feed ON posts(created_at DESC, id DESC) WHERE parent_id IS NULL;
  CREATE INDEX posts_replies ON posts(parent_id, created_at, id) WHERE parent_id IS NOT NULL;
  CREATE INDEX posts_thread ON posts(root_id, created_at, id) WHERE root_id IS NOT NULL;
  CREATE INDEX posts_author ON posts(author_id, created_at DESC, id DESC);
  CREATE INDEX posts_symbol ON posts(symbol, exchange, created_at DESC) WHERE symbol IS NOT NULL;
  CREATE INDEX posts_picks ON posts(created_at DESC, id DESC) WHERE is_editors_pick = 1;

  -- Uploaded images and videos. post_id is null between the upload and the post that attaches it.
  CREATE TABLE media (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    post_id TEXT REFERENCES posts(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    kind TEXT NOT NULL CHECK (kind IN ('image', 'video')),
    status TEXT NOT NULL CHECK (status IN ('processing', 'ready', 'failed')),
    -- image: the stored file ("image.jpg"); video: "master.m3u8" once ready.
    file TEXT,
    -- video: demuxer of the uploaded source ("mov" | "matroska") and its file name, kept until encoded.
    source_format TEXT,
    source_file TEXT,
    byte_size INTEGER NOT NULL,
    width INTEGER,
    height INTEGER,
    duration_ms INTEGER,
    progress INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX media_post ON media(post_id, position) WHERE post_id IS NOT NULL;
  CREATE INDEX media_owner ON media(owner_id, created_at);
  CREATE INDEX media_pending ON media(status) WHERE status <> 'ready';

  CREATE TABLE likes (
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (post_id, user_id)
  ) WITHOUT ROWID;
  CREATE INDEX likes_user ON likes(user_id);

  CREATE TABLE bookmarks (
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, post_id)
  ) WITHOUT ROWID;

  CREATE TABLE follows (
    follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    followee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (follower_id, followee_id)
  ) WITHOUT ROWID;
  CREATE INDEX follows_followee ON follows(followee_id);

  CREATE TABLE reports (
    post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reason TEXT NOT NULL,
    details TEXT,
    created_at INTEGER NOT NULL,
    resolved_at INTEGER,
    PRIMARY KEY (post_id, reporter_id)
  ) WITHOUT ROWID;

  -- One row per UTC day the tradinggurukul.ai research thread was posted.
  CREATE TABLE research_runs (
    day TEXT PRIMARY KEY,
    post_id TEXT REFERENCES posts(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL
  ) WITHOUT ROWID;

  -- Counters are kept by the database, so they cannot drift from the rows they count.
  CREATE TRIGGER likes_added AFTER INSERT ON likes BEGIN
    UPDATE posts SET like_count = like_count + 1 WHERE id = NEW.post_id;
  END;
  CREATE TRIGGER likes_removed AFTER DELETE ON likes BEGIN
    UPDATE posts SET like_count = like_count - 1 WHERE id = OLD.post_id;
  END;
  CREATE TRIGGER replies_added AFTER INSERT ON posts WHEN NEW.parent_id IS NOT NULL BEGIN
    UPDATE posts SET reply_count = reply_count + 1 WHERE id = NEW.parent_id;
  END;
  CREATE TRIGGER replies_removed AFTER DELETE ON posts WHEN OLD.parent_id IS NOT NULL BEGIN
    UPDATE posts SET reply_count = reply_count - 1 WHERE id = OLD.parent_id;
  END;
  `,
];

/** Opens (and creates or upgrades) the database. Pass ":memory:" for tests. */
export function openDatabase(path: string): Database {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true, strict: true });
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');

  const { user_version: version } = db.query<{ user_version: number }, []>('PRAGMA user_version').get()!;
  for (let i = version; i < MIGRATIONS.length; i++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[i]!);
      db.exec(`PRAGMA user_version = ${i + 1}`);
    })();
  }
  return db;
}
