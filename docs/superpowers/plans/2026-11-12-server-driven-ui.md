# Server-driven UI and service status

**Goal:** Change parts of the app from the backend, with no app update or OTA: the order and content of the home screen, banners and announcements, icons, a full-screen maintenance page, and per-service outage messages with an expected end time.

**Approach:** Add two backend modules, `ui` (screen layouts and image assets) and `status` (service status). Postgres is the source of truth for both. The app gets one bootstrap call that says what has changed, a renderer that draws screens from a fixed set of blocks, and a gate that shows maintenance and outage states. Everything on the app side is plain JavaScript using libraries already installed, so after one OTA-enabled build it can all ship by OTA.

**Status:** draft for review. Nothing is built yet. The open questions are at the end.

---

## 1. What it can and can't do

| Can change from the server, live | Still needs an app release |
|---|---|
| Order of home sections, showing or hiding a section | A new kind of block (new component) |
| Section titles, text, counts (e.g. "show 6 markets") | New screens or navigation |
| Banners, announcements, promo images | New native features |
| Icons and artwork (bundled names or downloaded images) | Changing how charts, trading or AI chat behave |
| Full-screen maintenance, per-service outage messages with an end time | |
| Scheduling: show from / until | |
| Targeting: platform, app version, signed-in or not | |

Fast, data-heavy screens stay fully native: charts, orders, AI chat. The server only arranges and labels them; it never draws their data.

---

## 2. How it works end to end

```
Supabase Studio / admin API
        │ edit rows
        ▼
Postgres: ui_layouts, ui_assets, service_status
        │
        ▼
Backend ── GET /api/v1/app/bootstrap        (what changed: versions, status, TTL)
        ── GET /api/v1/ui/screens/:screen    (one screen's layout, with ETag)
        ── GET /api/v1/ui/assets/:file       (icons and images, cached forever)
        ── 503 SERVICE_UNAVAILABLE from any module that is switched off
        │
        ▼
App ── on launch, on foreground (if TTL expired), on pull-to-refresh:
        1. show the cached layout and status immediately
        2. call bootstrap; refetch only screens whose version changed (ETag)
        3. save the new layout; re-render
        4. app status "maintenance" → full-screen maintenance page
           service status "down" → that feature shows an outage message
```

The app always has something to show, in this order of preference: the newest valid layout from the server, then the last one cached on the phone, then the default layout bundled in the app.

---

## 3. Backend

Two modules, following the existing pattern (`modules/<domain>/` with `domain`, `application`, `infrastructure`, `http`, and a `create…Module` in `index.ts`). Validation and targeting rules are plain TypeScript in `domain/`, with no Hono or Drizzle there.

### 3.1 `status` module

**Table `service_status`** (one row per service, seeded by the migration):

| Column | Type | Notes |
|---|---|---|
| `service` | text, primary key | `app`, `auth`, `market`, `ai`, `community`, `paper_trading`, `backtesting`, `news` |
| `state` | enum | `OPERATIONAL`, `DEGRADED`, `MAINTENANCE`, `DOWN` |
| `title` | text, ≤ 80 chars | e.g. "AI Insights is being upgraded" |
| `message` | text, ≤ 400 chars | shown under the title |
| `starts_at` | timestamptz, nullable | future value = planned maintenance, announced in advance |
| `expected_until` | timestamptz, nullable | shown as "back in about 2 hours" |
| `allow_user_ids` | uuid[] | testers who bypass the block (so you can check a fix in production) |
| `updated_at`, `updated_by` | | audit |

**Rules (domain, pure):**
- The effective state of a service is its row, but only between `starts_at` and `expected_until`. Before `starts_at`, the app shows an "upcoming maintenance" notice. After `expected_until`, the state is still in force until someone changes it, but the app says "taking longer than expected" instead of a countdown that has already run out.
- If `app` is `MAINTENANCE` or `DOWN`, every service counts as unavailable.
- Phase 3 adds automatic signals (section 7). A manual setting always wins over an automatic one.

**Enforcement:** middleware `requireService('ai')` mounted on each module's routes. While a service is unavailable, its routes return:
```json
HTTP 503  Retry-After: 5400
{ "error": { "code": "SERVICE_UNAVAILABLE", "service": "ai", "title": "...", "message": "...", "expectedUntil": "2026-11-12T18:00:00Z" } }
```
`/health/*`, `/api/v1/app/bootstrap`, the status endpoint and login stay reachable. Old app versions also get this clean message.

**Endpoint:** `GET /api/v1/status` (public, no login): every service's effective state. It's also included in bootstrap.

### 3.2 `ui` module

**Table `ui_layouts`** (append-only history; publishing a change = inserting a row):

| Column | Type | Notes |
|---|---|---|
| `id` | uuid | |
| `screen` | text | `home` first; later `market`, `profile`, `community_header`… |
| `version` | integer | increases per screen |
| `layout` | jsonb | the blocks (section 4) |
| `status` | enum | `DRAFT`, `PUBLISHED`, `ARCHIVED` |
| `targets` | jsonb | optional: `{ platforms, minAppVersion, maxAppVersion, audience }` |
| `note` | text | what changed, e.g. "Move news below discover" |
| `created_at`, `created_by` | | audit |

The live layout for a screen is the newest `PUBLISHED` row that passes validation and matches the requesting app. **Rollback** means publishing an older version again.

**Table `ui_assets`** (icons and images, stored in Postgres like community post images):

| Column | Notes |
|---|---|
| `hash` | sha-256 of the bytes, primary key, part of the URL |
| `name` | e.g. `gift`, `gift-selected` |
| `mime` | `image/png`, `image/webp` or `image/svg+xml` only |
| `bytes` | bytea, ≤ 256 KB |
| `width`, `height` | checked on upload |

**Validation:** a zod schema in `domain/blocks.ts` lists every block type and its props, with length limits and allowed values.
- **Admin API:** a layout is validated before it's saved.
- **Rows typed into Supabase Studio:** validated when read. An invalid row is skipped (the previous version stays live), logged, and reported by `GET /api/v1/ui/admin/validate`.
- An unknown block type is not an error. It's passed through, and older apps skip it (section 5.4).

**Endpoints:**

| Endpoint | Auth | Purpose |
|---|---|---|
| `GET /api/v1/app/bootstrap` | public | `{ ttlSeconds, status, screens: { home: { version, etag } }, minAppVersion }`. One small call answers "has anything changed?" |
| `GET /api/v1/ui/screens/:screen` | public | layout JSON, `ETag`, and `Cache-Control: no-cache` (always revalidate, 304 if unchanged) |
| `GET /api/v1/ui/assets/:hash.:ext` | public | the image, `Cache-Control: public, max-age=31536000, immutable` |
| `POST /api/v1/ui/admin/layouts` | admin token | validate and save (draft or publish) |
| `POST /api/v1/ui/admin/layouts/:id/publish` | admin token | publish or roll back |
| `POST /api/v1/ui/admin/assets` | admin token | upload an image; returns its URL |
| `PUT /api/v1/status/admin/:service` | admin token | set a service's state |
| `GET /api/v1/ui/admin/validate` | admin token | which rows are invalid and why |

There are no admin roles yet, so admin endpoints use a secret `ADMIN_API_TOKEN` set in Dokploy, compared in constant time, plus a rate limit. Supabase Studio, behind its basic auth, also works as an admin tool from day one.

**Request context:** the app sends `X-App-Version` (from `expo-constants`) and `X-App-Platform` (`ios` / `android` / `web`) for targeting. Layouts are the same for every user in the same target group, so responses can be cached. They are never personalised per user.

**Caching on the server:** published layouts and status are kept in memory for 10 seconds per process, so a burst of app launches costs at most one query every 10 seconds. Postgres stays the source of truth. A change in Studio reaches the API within 10 seconds.

---

## 4. Layout format

```json
{
  "schemaVersion": 1,
  "screen": "home",
  "ttlSeconds": 600,
  "blocks": [
    { "id": "hero", "type": "hero", "props": { "cta": { "label": "Explore markets", "action": { "type": "navigate", "to": "/(tabs)/market" } } } },
    { "id": "diwali", "type": "banner",
      "visible": { "from": "2026-11-12T00:00:00Z", "until": "2026-11-20T00:00:00Z", "platforms": ["android", "ios"] },
      "props": { "title": "Diwali trading challenge", "body": "Paper-trade this week and climb the leaderboard.",
                 "tone": "promo", "icon": { "name": "gift", "url": "https://…/api/v1/ui/assets/3f9a….png" },
                 "action": { "type": "navigate", "to": "/(tabs)/community" }, "dismissible": true } },
    { "id": "shortcuts", "type": "shortcuts", "props": { "items": [
        { "label": "Search", "icon": { "name": "add" }, "action": { "type": "search" } },
        { "label": "Markets", "icon": { "art": "home-markets" }, "action": { "type": "navigate", "to": "/(tabs)/market" } },
        { "label": "Community", "icon": { "art": "home-community" }, "action": { "type": "navigate", "to": "/(tabs)/community" } } ] } },
    { "id": "discover", "type": "discover_markets", "props": { "title": "Discover markets", "count": 6, "sort": "volume" } },
    { "id": "news", "type": "market_news", "props": { "title": "Market news", "count": 3 },
      "visible": { "whenServiceUp": "news" } }
  ]
}
```

**Common fields on every block:**
- `id`: stable and unique. Used for dismissals and as the React key.
- `type`: from the block catalogue below.
- `props`: specific to the type.
- `visible` (optional): `from` / `until`, `platforms`, `minAppVersion`, `audience` (`all`, `signed_in`, `signed_out`), and `whenServiceUp` (hide the block while that service is down).

**Block catalogue, version 1:**

| Type | Props | Notes |
|---|---|---|
| `hero` | headline override (optional), `cta` | Live headline ("Crypto is up today") and coin chips stay computed in the app |
| `ai_prompt` | placeholder text | Today's home AI prompt |
| `shortcuts` | `items[]`: label, icon, action (max 8) | |
| `discover_markets` | title, count (1–12), sort (`volume`, `gainers`, `losers`) | Data still comes from the existing market query |
| `market_news` | title, count (1–10) | Data from the existing news API |
| `banner` | title, body, tone (`info`, `promo`, `warning`, `success`), icon, action, dismissible | |
| `announcement` | title, body, image, action | Larger card, for launches |
| `image_promo` | image, aspect ratio, action, alt text | Alt text is required for accessibility |
| `spacer` | size (`sm`, `md`, `lg`) | |

**Icons:** `{ "name"?: bundled GlassIcon name, "art"?: bundled illustration, "url"?: downloaded image, "selectedUrl"?: pressed or selected state }`. The app uses the bundled icon when it has that name; otherwise it downloads the URL, showing a neutral placeholder until it loads. Once loaded, images stay on the phone's disk (`expo-image`, `cachePolicy: "disk"`). A changed image gets a new hash and therefore a new URL, so phones never show a stale icon.

**Actions** are an allowlist. The server can never run code:
- `navigate`: only to routes listed in the app's route table, with validated parameters;
- `open_instrument`: symbol and exchange;
- `search`: opens the search sheet;
- `open_url`: `https` only, opened in the system browser;
- `dismiss`.

Anything else is ignored.

**Text:** plain strings with length limits. No HTML and no markdown links, so a layout can't inject content.

---

## 5. App

### 5.1 Files

| File | Purpose |
|---|---|
| `src/lib/sdui/schema.ts` | Lenient parser (like `aiCharts.ts`): validates blocks, drops invalid ones, keeps unknown types out of rendering. Pure, unit-tested |
| `src/lib/sdui/actions.ts` | Allowlisted actions → `router.push` / browser |
| `src/lib/sdui/cache.ts` | AsyncStorage (already installed): last good layout, ETag, fetched-at, per screen. Dismissed block ids |
| `src/lib/sdui/defaults/home.json` | Default layout, identical to today's home page |
| `src/lib/sdui/useScreenLayout.ts` | Cache → bootstrap → conditional fetch → save, with the refresh rules below |
| `src/lib/status/useServiceStatus.ts` | Effective status per service from bootstrap, plus 503s seen from any API call |
| `src/components/sdui/BlockRenderer.tsx` | Maps `type` → component; skips unknown types; one error boundary per block |
| `src/components/sdui/blocks/*.tsx` | `Banner`, `Announcement`, `ImagePromo`, `Shortcuts`, `Spacer`, plus wrappers around the existing `HomeNews`, `HomeQuoteCard` row, hero and AI prompt |
| `src/components/sdui/RemoteIcon.tsx` | Bundled name → bundled art → URL, with placeholder |
| `src/components/status/MaintenanceScreen.tsx` | Full screen: title, message, countdown, "Try again" |
| `src/components/status/ServiceNotice.tsx` | Inline banner or full-tab "temporarily unavailable" for one service |

### 5.2 Home screen

`(tabs)/markets.tsx` keeps its data queries (tickers, live prices, search, directory view, welcome gift) and replaces the fixed list of sections with `<BlockRenderer blocks={layout.blocks} />`. Blocks get the data they need through props and context from the screen, so moving a block never changes how its data loads.

**Day one shows no visible change:** the default layout and the first published layout both match today's home page exactly (including your Discover-above-News order).

### 5.3 Refreshing: when the app asks the server

1. **Show from cache first.** Layout and status come from AsyncStorage instantly; users never wait on the network to see the home screen.
2. **Check bootstrap when:**
   - the app launches;
   - the app returns to the foreground and the server's `ttlSeconds` has passed (default 600; the server can shorten it during a launch);
   - the user pulls to refresh on Home.
3. **Fetch a screen only if its version changed.** The app sends `If-None-Match`. If nothing changed, it gets `304` with no body.
4. **Status updates faster.** Bootstrap reports status with its own TTL (60 seconds). Any `503 SERVICE_UNAVAILABLE` from any API call updates status immediately, without waiting for the TTL.
5. **While the maintenance screen is showing,** the app checks bootstrap every 30 seconds and when "Try again" is tapped, so it unlocks itself when the service comes back.
6. **No background timers otherwise.**
7. **Offline:** keep showing the cache. If there's no cache, use the bundled default.

**Expected load:** about one bootstrap call per app open, plus a few small `304` checks. A change made in Studio reaches active users within the TTL (10 minutes by default), or right away on their next launch.

**Later, for instant changes:** a silent push (needs `expo-notifications`, a native module, so one build) or a "config changed" message on the existing market WebSocket.

### 5.4 Forward and backward compatibility

- **Unknown block type** (from a newer layout): skipped. Old apps keep working while you add blocks for new ones.
- **Breaking format change:** bump `schemaVersion`. The server keeps serving the last layout of the old version to apps that only understand that one, using `targets.minAppVersion` / `maxAppVersion`.
- **One block crashing** is caught by its own error boundary. The rest of the screen still renders.

### 5.5 Maintenance and outages in the app

- **Root gate in `app/_layout.tsx`:** if `app` is in maintenance or down, render `MaintenanceScreen` instead of the app, unless the signed-in user is in `allow_user_ids`.
- **Per service:**
  - `ai` down → Insights tab shows `ServiceNotice` with the message and "back in about 2 hours"; home's AI prompt hides;
  - `community` down → the tab shows the notice, and posting is disabled;
  - `paper_trading` down → order buttons are disabled with the reason, while portfolio and positions stay readable;
  - `market` degraded → a thin banner ("Prices may be delayed").
- **Upcoming maintenance** → a dismissible banner on Home: "Scheduled maintenance tonight 01:00–03:00 IST".
- **Backend unreachable altogether** → after the request fails, show "We can't reach our servers" with retry, instead of broken screens.

---

## 6. How you'd use it

**Move News above Discover again:**
1. In Studio, copy the published `home` layout row.
2. Swap the two blocks, set `status = PUBLISHED` and add a note.
3. Phones update within 10 minutes. To undo, publish the previous version again.

**Put AI in maintenance for 2 hours:**
In Studio's `service_status`, set the `ai` row to `state = MAINTENANCE`, add a title and message, and set `expected_until` to now + 2 hours. The AI API returns 503 within 10 seconds, apps show the notice within 60 seconds, and testers in `allow_user_ids` can still use it. Set the row back to `OPERATIONAL` when done.

**Run a promo banner for a week:** add a `banner` block with `visible.from` / `until` and an uploaded icon (`POST /ui/admin/assets` returns the URL).

An admin page with forms, a preview and one-click rollback comes in phase 4.

---

## 7. Phases

- [ ] **Phase 1: backend foundations.**
  - `status` module: table, seed, domain rules, `requireService` middleware on every module, public endpoint.
  - `ui` module: tables, block schema, resolution and targeting, screen and asset endpoints, ETag.
  - `GET /app/bootstrap`, admin endpoints behind `ADMIN_API_TOKEN`.
  - Migration `0011`, which only adds new tables.
  - Seed the home layout so it matches today's home page.
- [ ] **Phase 2: app renderer and gate.**
  - The `sdui` library, cache and refresh rules, `BlockRenderer`, and blocks for today's home sections.
  - Home converted, with no visible change.
  - `MaintenanceScreen`, `ServiceNotice`, 503 handling in the shared `api()` client, and app version and platform headers.
- [ ] **Phase 3: new content blocks and automatic status.**
  - Blocks: `banner`, `announcement`, `image_promo`, plus `RemoteIcon` with uploads.
  - Automatic signals: each module reports its own health through a `HealthReporter` port, and the status module combines them with the manual rows:
    - Workers AI quota used up → `ai` down until 00:00 UTC;
    - Binance feed stale → `market` degraded;
    - backtest sandbox unavailable → `backtesting` down.
- [ ] **Phase 4 (optional): tools and other screens.**
  - Admin web page with a live preview.
  - Instant refresh via push.
  - More screens: Market tab sections, Profile, Community header.

**Release:** the app side needs the next preview build (the first one with OTA enabled). From then on, app changes ship by OTA and content changes by editing rows.

---

## 8. Testing

**Backend:**
- Domain tests:
  - block validation: limits, unknown types, actions allowlist;
  - status windows: before start, during, after expected end;
  - targeting by platform, version and audience.
- API tests on PGlite:
  - publish, rollback, ETag and 304;
  - an invalid Studio row is skipped and the previous version served;
  - 503 shape and `Retry-After`; allowlisted testers pass;
  - assets are served with immutable caching, and wrong MIME types or sizes are rejected.

**App:**
- Parser tests: invalid blocks dropped, unknown types skipped, actions allowlist enforced.
- Refresh rules with a fake clock: TTL, foreground, 304, offline and the fallback chain.
- Status merging: a 503 overrides cached status.

**Shared contract:**
- `contracts/ui/home.v1.json` must pass the backend schema and parse identically in the app.
- One test per block that every documented prop is understood by both sides.

**Manual:**
- Change the home order, run a banner, put AI in maintenance, then bring it back. Do it on the preview build, on web, and offline.

---

## 9. Risks and how they're handled

| Risk | Handling |
|---|---|
| A bad edit in Studio breaks the home page | Validated when read; the invalid row is skipped and the previous version stays live; cache and bundled default behind it |
| Maintenance left on by mistake | Countdown changes to "taking longer than expected"; the admin validate endpoint lists services that are past `expected_until` |
| Locking yourself out during maintenance | `allow_user_ids` bypass; login, bootstrap and status always stay reachable |
| Server used to push harmful content | No code or HTML; actions allowlisted; image types and sizes limited; admin endpoints need a token |
| App store rules on remote changes | Only data and layout change, never executable code, which both stores allow |
| Load from many phones | One small bootstrap call per open, 304s, a 10-second server cache, immutable image caching |
| Layout drift between app versions | `schemaVersion`, targets by app version, unknown blocks skipped |

---

## 10. Open questions for review

1. **Services:** is the list right (`app`, `auth`, `market`, `ai`, `community`, `paper_trading`, `backtesting`, `news`), or do you want finer-grained ones, such as `community_posting` separate from reading?
2. **Admin:** are Supabase Studio plus `ADMIN_API_TOKEN` enough for phases 1–3, or do you want real admin users (an admin role in identity) earlier?
3. **Images:** stored in Postgres (as above, ≤ 256 KB each), or in Cloudflare R2 behind a CDN? Postgres keeps everything in one place; R2 scales better for large promo images.
4. **Default refresh TTL:** 10 minutes for layouts and 60 seconds for status. Shorter means faster changes and a little more traffic.
5. **Which screens after Home:** Market tab, Profile, Community header, or the Insights welcome screen?
6. **Maintenance bypass:** testers by user id, or also a hidden "staff" switch in the app?
