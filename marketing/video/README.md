# TradingGurukul product film

## Instagram release reel

`npm run render:app-reel` exports a 16-second 1080×1920 app-only reel to `out/tradinggurukul-app-only-reel.mp4`. It contains full-frame captures of six mobile app screens, clean swipe cuts and the locally synthesized music. The screen captures are demo mode previews. Edit order and pacing in `src/AppOnlyReel.tsx`; recapture from the app with `CAPTURE_OUTPUT=public/mobile-reel node capture/higgsfield.mjs` after starting Expo in demo mode on port 8481.

`npm run render:reel` exports an 18-second, 1080×1920 MP4 to `out/tradinggurukul-release-reel.mp4`. The `ReleaseReel` composition uses the existing real terminal and AI/backtest captures, a chart-led neon visual style, and a short edit of the original synthesized score. The AI scene is labeled as a demo conversation, and the backtest shows the actual losing example rather than implying returns. Edit copy and timing in `src/ReleaseReel.tsx`.

A one-minute film (1920×1080, 60 fps) in three chapters: the web terminal, the AI agent in the app, and backtesting. Built in Remotion from real captures.

## Rebuild

1. `npm run capture:server` — a private API on port 4411: the real backend modules on an in-memory Postgres, live public Binance prices, one demo account. No Docker. Restart it before each capture run.
2. In `frontend/webapp`: `API_PROXY_TARGET=http://localhost:4411 npx react-router dev --port 5411`.
3. In `app`: `EXPO_PUBLIC_API_URL=http://localhost:4411 npx expo start --web --port 8481`.
4. `npm run capture` (terminal) and `npm run capture:agent` (AI agent and backtester). Needs network for Binance.
5. `npm run audio` — synthesizes the score and sound effects (Python with numpy).
6. `npm run render` (1080p) or `npm run render:4k`. Output goes to `out/`.

Timing for picture and sound lives in `src/schedule.ts`; camera, headlines and layout are in `src/Film.tsx`.

## The agent conversation

By default the capture server uses a stand-in model (`capture/stand-in.ts`): it calls the app's real `draft_strategy` and `run_backtest` tools, so the cards and numbers come from the real engine, but the reply text is scripted. The film says "Demo conversation" on screen. To film the real model instead, start the server with `AGENT=mimo npm run capture:server` (reads the `MIMO_*` settings from `elysia-backend/.env`), then recapture the agent.

## What the film claims

Only features that ran during capture. No returns or performance claims; the agent's backtest in the film is a losing one and says so.
