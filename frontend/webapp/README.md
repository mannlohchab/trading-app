# TradingGurukul web app (`frontend/webapp`)

The web client for the TradingGurukul backend ([`../../elysia-backend`](../../elysia-backend)). It has two parts that share one origin and one login:

| Part | What it is | Where it lives |
|---|---|---|
| **Terminal** | The charting and trading terminal. Plain JavaScript (native ES modules, no build step), served as static files at `/terminal/`. The AI home page is at `/`. | `public/terminal/` |
| **Sign-in pages** | `/login`, `/signup` and `/verify-phone` (phone OTP). A small React Router 8 app in SPA mode (`ssr: false`) with Tailwind 4 and Better Auth's React client. | `app/` |
| **Landing page** | What a signed-out visitor sees at `/` (`app/routes/app-layout.tsx` renders it instead of redirecting to `/login`). Static marketing with local sample data; the price tape reads Binance's public ticker from the browser and falls back to labelled sample prices. Coin renders are copied from the mobile app's assets into `public/landing/`. | `app/components/landing/` |

The mobile app (`../../app`) is a separate client of the same backend.

## URLs

| URL | Served from |
|---|---|
| `/` | `public/terminal/index.html` |
| `/css/*`, `/js/*`, `/img/*`, `/data/*` | the same paths under `public/terminal/` (404 if missing) |
| `/terminal`, `/terminal/*` | 404: the storage folder is not a URL |
| `/login`, `/signup`, `/verify-phone` and any other path | the React shell (`build/client/index.html`), which routes client-side; unknown paths show its "page not found" |
| `/assets/*` | hashed React build assets |
| `/api/*`, `/health` | proxied to the backend (including WebSockets) |

The terminal's folder list (`css`, `js`, `img`, `data`) is defined twice and must stay in sync: `TERMINAL_DIRS` in [`vite.config.ts`](vite.config.ts) (development) and the `location` rules in [`nginx/default.conf.template`](nginx/default.conf.template) (production). A new top-level terminal folder has to be added to both.

The build copies `public/` into `build/client/`, so the production image contains `build/client/terminal/…` and nginx serves it from the root with the same rewrite as Vite.

## Sign-in hand-off

The terminal and the sign-in pages use the same Better Auth session cookie (same origin, no CORS).

- A signed-out visitor to `/` is sent to `/login` (`public/terminal/js/app/main.js`, `boot()`). Anyone whose account is not `ACTIVE` also counts as signed out for the terminal, so a user who still has to verify their phone ends up at `/verify-phone` via `/login`.
- After signing in, signing up or verifying, the React pages call `EnterTerminal` (`app/components/AuthShell.tsx`), which does a full page load to `/` because the terminal is outside the router. It stops after 3 hops in 10 seconds and shows a message instead of looping.
- Signing out from the terminal's menu ends the shared session.

## How it talks to the backend

Every request is **same-origin**: the browser calls relative `/api/v1/...` paths.

- The terminal uses `/api/v1/terminal/*` and the WebSocket `/api/v1/terminal/ws` (backend module `elysia-backend/src/modules/terminal`).
- The sign-in pages use `/api/v1/auth/*` (`sign-in/email`, `sign-up/email`, `get-session`, `phone-number/send-otp`, `phone-number/verify`, `sign-out`).
- In development, the Vite dev server proxies `/api` (including the WebSocket) and `/health` to the backend. In production, nginx in this image does the same.

## Development

Start the backend first (see its README). It listens on `http://localhost:4001`. Then:

```bash
bun install
bun run dev          # http://localhost:5173
```

Add `http://localhost:5173` to the backend's `AUTH_TRUSTED_ORIGINS`. Better Auth rejects sign-in POSTs from origins it doesn't trust.

To use another backend, such as staging, without running one locally:

```bash
API_PROXY_TARGET=https://staging.example.com bun run dev
```

When the target isn't localhost, the proxy presents requests as coming from the target's own origin, so the remote backend's origin check passes.

The seeded local test user is `test@gmail.com` / `pass1234`; it is already active, so there's no OTP step. With `SMS_PROVIDER=console`, OTPs for new users are printed in the backend log.

Other scripts:

```bash
bun run typecheck
bun run build        # → build/client (static files: React shell + terminal)
```

> Run `build` with `bun run`, which uses Node. React Router's SPA prerender fails under Bun's own runtime (`bun --bun`). The CLI may warn that the Node version is older than it wants; on Node 22.14 the build still works.

Terminal panels follow the contract in [`docs/panel-contract.md`](docs/panel-contract.md).

## Production (Docker)

The image builds the app and serves it with nginx. nginx also reverse-proxies `/api` (with WebSocket upgrades) and `/health` to `BACKEND_URL`.

```bash
docker build -t tradinggurukul-webapp .
docker run -p 8080:80 -e BACKEND_URL=http://backend:4001 tradinggurukul-webapp
```

- `BACKEND_URL` is the backend's address **without a path**. Prefer its internal Docker-network address over its public domain: going back out through the public proxy would make every user appear to come from this server's IP.
- Add this site's public origin, e.g. `https://trade.example.com`, to the backend's `AUTH_TRUSTED_ORIGINS`.
- nginx forwards exactly one `X-Forwarded-For` entry: the client IP it resolved, trusting private-network proxies such as Traefik. Set `TRUSTED_PROXY_IP_HEADER=x-forwarded-for` on the backend so its per-IP rate limits see real clients.

## Third-party code

The terminal began as a vendored third-party application; its original licence and provenance are recorded in [`../../docs/third-party/terminal-frontend/`](../../docs/third-party/terminal-frontend/), outside the published site.
