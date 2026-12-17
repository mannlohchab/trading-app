# TradingGurukul community service

The community behind `/community` in the web app and the mobile app: posts with text, photos or a
video, threads of replies, likes, saves, follows, reports, and **tradinggurukul.ai**, the first account,
which posts a research thread every day.

It is an Express app with its own storage. The Elysia API (`../elysia-backend`) is its only client:

```
browser / app ──► Elysia API :4001 ──► community service :4002 ──► SQLite + files on disk
                  checks the session,      posts, threads, media,        ffmpeg → HLS
                  says who is asking       tradinggurukul.ai research
                        ▲                          │
                        └── symbol checks, the daily research note ◄──┘
```

Elysia is only the middle: it authenticates the user, adds who they are, and streams the request
and the answer through (`src/modules/community` there). Nothing here trusts a browser.

## Run

```bash
bun install
bun run dev          # :4002, data in ./data
bun test             # 90 tests; the video ones need ffmpeg and are skipped without it
bun run typecheck
```

`./run.sh` at the repository root starts it with everything else (data in `.run/community`).
Configuration is in `.env.example`. Video needs `ffmpeg` and `ffprobe` on the PATH; without them
the service still runs, stores images as uploaded and refuses videos with a clear message.

## The three surfaces

| Path | Who calls it | Guard |
|---|---|---|
| `/v1/*` | The Elysia gateway, for a signed-in user | `x-internal-secret` + `x-user-id` (+ `x-user-profile`, `x-public-base-url`) |
| `/media/:id/*` | Anyone with the link (image tags and video players cannot send a session) | None; ids are random UUIDs, and only media of visible posts by active accounts is served |
| `/internal/*` | The gateway and ops | `x-internal-secret` |

`GET /health` is open and reports whether video is available and how many videos are encoding.

The secret is `COMMUNITY_SERVICE_SECRET`, the same value on both sides (required in production).
The service listens on `127.0.0.1` unless `HOST` says otherwise; never expose `:4002` publicly.

### `/v1` (public as `/api/v1/community/*`)

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/feed?tab=foryou\|editors\|following\|saved&limit=20&cursor=` | Newest first; top-level posts only. `&symbol=BTCUSDT[&exchange=]` narrows to an instrument, `&author=<userId>[&kind=posts\|replies\|media]` to one person. → `{ posts, nextCursor }` |
| POST | `/posts` | `{ content, symbol?, exchange?, mediaIds?, parentId? }` → 201 `{ post }`. `parentId` makes it a reply. `content` may be empty when media is attached. `image` (a base64 data URL) is still accepted from older app builds. |
| GET | `/posts/:id/thread` | `{ post, ancestors, replies, nextCursor }`: the post, the chain it replies to (top-level first) and its direct replies, oldest first. |
| GET | `/posts/:id/replies?cursor=` | More direct replies. |
| GET | `/posts/:id` | `{ post, comments, nextCommentCursor }`: every reply in the thread as a flat list, for older app builds. |
| PATCH / DELETE | `/posts/:id` | Edit `{ content }` or delete (with its replies and media). Author only. |
| PUT / DELETE | `/posts/:id/like`, `/posts/:id/bookmark` | Idempotent. Like returns `{ liked, likeCount }`. |
| GET / POST | `/posts/:id/comments`, DELETE `/comments/:id` | Replies under the names older app builds use. |
| POST | `/posts/:id/report` | `{ reason, details? }` |
| GET | `/users/:id` | `{ user, postCount, followerCount, followingCount, following }` |
| PUT / DELETE | `/users/:id/follow` | Idempotent. |
| POST | `/media` | `multipart/form-data` with one `file` → 201 `{ media }`. A photo is `ready` at once; a video is `processing`. |
| GET / DELETE | `/media/:id` | The uploader's view of an upload (status, progress), or discard it before posting. |

A post: `{ id, content, media: [{ id, kind, status, url, posterUrl, width, height, durationSeconds, progress, error }], imageUrl, symbol, exchange, likeCount, replyCount, commentCount, createdAt, editedAt, liked, bookmarked, following, isEditorsPick, isOwn, hidden, pending, parentId, rootId, replyTo, author: { id, username, displayName, avatarUrl, verified } }`.

Errors are `{ error, code }`; validation errors add `fields: { <field>: <message> }`.

### `/internal`

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/research/run` | `{ day?, force? }`: post the research note now (`bun run research:post [--day YYYY-MM-DD] [--force]`). |
| POST | `/users/:id/deactivate` | An account asked to be deleted: hide everything it posted. It comes back if the account signs in again. |
| DELETE | `/users/:id` | Remove an account with everything it posted, liked, saved and followed. |
| PUT / DELETE | `/posts/:id/editors-pick` | Put a post in, or take it out of, the Research tab. |
| POST | `/posts/:id/unhide` | A moderator cleared a post that reports had hidden: it is shown again and its open reports are closed, so the count starts over. |

## Video

The idea is the one in [hiteshchoudhary/video-streaming](https://github.com/hiteshchoudhary/video-streaming)
(upload with multer, ffmpeg cuts the file into HLS segments, the player loads the playlist), made
safe for files from strangers and adaptive:

1. **Upload.** multer streams the file to `<data>/tmp`; it is never held in memory. Limits:
   `VIDEO_MAX_MB` (100), `VIDEO_MAX_SECONDS` (600).
2. **Check.** The first bytes decide what the file is (MP4/MOV or WebM/Matroska; the declared type
   and the name are ignored). `ffprobe` then reads it with that demuxer named and only the `file`
   protocol allowed, so a playlist or script renamed to `.mp4` is never interpreted. No video
   stream, unreadable, too long → 400 before any encoding. A recording made in a browser
   (MediaRecorder WebM) has no duration in its header; its length is then taken from its last
   video packet.
3. **Encode**, in the background (`VIDEO_TRANSCODE_CONCURRENCY` at a time): a poster frame, then
   H.264/AAC renditions cut into 4-second MPEG-TS segments with keyframes at the same times in
   every rendition: 360p plus the best the source allows up to `VIDEO_MAX_HEIGHT` (720). Portrait
   video keeps its shape; nothing is upscaled. A master playlist lists them with bandwidth,
   resolution and codecs, and the player (hls.js, or Safari itself) switches between them.
4. **Serve.** `/media/<id>/master.m3u8`, `v0/index.m3u8`, `v0/seg_000.ts`, `poster.jpg`, with range
   requests. Only those file names exist; the uploaded source is deleted once encoded.

A post can be published while its video is still encoding: until it is ready only the author sees
the post (`pending: true`, with `progress`). If the process stops mid-encode, the video is encoded
again at the next start. A failed encode marks the upload `failed` and cleans up; a post that
already carried it is then shown to everyone without the video (only its author still sees the
failed attachment), unless it has no text and nothing else attached.

Photos (JPEG, PNG, WebP, GIF; `IMAGE_MAX_MB` 8) are re-encoded without their metadata (phone
photos carry GPS coordinates) and capped at 2048 px; GIFs are kept as uploaded. Before anything is
decoded the pixel size is read from the file's header bytes: more than 40 megapixels or 12,000 px
on a side is refused (a small file can declare a canvas that takes gigabytes to decode), and at
most two images are decoded at a time.

## tradinggurukul.ai

The account exists from the first start (verified, cannot be deleted or impersonated: a user who
picks the same username is a different, unverified account) with a welcome post. Once a day, after
`DAILY_RESEARCH_HOUR_UTC` (01:00 UTC = 06:30 IST), the service asks the Elysia API for the day's
research note (`GET /internal/v1/community/daily-research?day=`) and posts it as a thread: a lead
post tagged with a symbol, then movers, volume leaders and headlines as replies. The API builds
every number from market data; a model only writes the opening paragraph, and a plain summary
stands in when no model answers. A day is posted once (`research_runs`); while the API has no
data or is not up yet, the service retries.

## Rules

- **Visibility.** Posts of deactivated accounts, posts hidden by reports (5 different reporters),
  and posts whose video is still encoding are visible only to their author. Their media is not
  served. Reports alone never hide a tradinggurukul.ai post, and `/internal/posts/:id/unhide` brings a
  hidden post back.
- **Rate limits** per user per hour: 10 posts, 60 replies, 40 uploads → 429. tradinggurukul.ai is exempt.
  Upload attempts count too (refused or discarded files), so uploading and discarding in a loop is
  limited as well.
- **Counts** (likes, replies) are kept by SQLite triggers, so they survive cascading deletes.
- **Text** is plain text: control and direction-override characters are removed. Up to 5000
  characters in a post, 2000 in a reply; up to 4 photos or 1 video per post.
- **Housekeeping**, hourly: uploads never posted are removed after a day, and so are media folders
  that no row refers to any more.

## Layout

```
src/
  index.ts, composition.ts, config.ts
  domain/        rules.ts (text, limits, cursors) · media.ts (file types, renditions, playlists)
  db/            database.ts (SQLite schema and migrations)
  repository.ts  all SQL
  service.ts     use cases and the JSON shapes
  media/         ffmpeg.ts · media.service.ts (uploads, encoding) · video-queue.ts · storage.ts
  research/      daily-research.ts (tradinggurukul.ai) · elysia-client.ts (calls back into the API)
  http/app.ts    the Express app
tests/           rules · api · media (real ffmpeg) · research
```

Moving to another database means reimplementing `repository.ts`; nothing else contains SQL.
