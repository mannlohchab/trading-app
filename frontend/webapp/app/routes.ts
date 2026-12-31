import { type RouteConfig, index, layout, route } from "@react-router/dev/routes";

export default [
  // "/" sends people to the AI home or the login page.
  index("routes/index.tsx"),
  route("login", "routes/login.tsx"),
  route("signup", "routes/signup.tsx"),
  route("verify-phone", "routes/verify-phone.tsx"),
  // Public, read-only share link for a backtest session.
  route("shared/:token", "routes/shared-backtest.tsx"),
  // Signed-in pages share the sidebar, the floating AI and the market data.
  layout("routes/app-layout.tsx", [
    route("home", "routes/ai-home.tsx"),
    // Old chat links: the conversation opens on the AI home.
    route("c/:id", "routes/chat.tsx"),
    route("market", "routes/market.tsx"),
    route("chart", "routes/chart.tsx"),
    // Strategy lab: build rules, run them on history, read the analysis (?run=<id>).
    route("backtest", "routes/backtest.tsx"),
    // Replay sessions, traded by hand: four tabs under one header, and the new-session form.
    route("backtests", "routes/backtests-layout.tsx", [
      index("routes/backtests.tsx"),
      route("sessions", "routes/backtests-sessions.tsx"),
      route("trades", "routes/backtests-trades.tsx"),
      route("analytics", "routes/backtests-analytics.tsx"),
      route(":id", "routes/backtest-detail.tsx"),
    ]),
    route("backtests/new", "routes/backtest-new.tsx"),
    route("portfolio", "routes/portfolio.tsx"),
    route("portfolio/analytics", "routes/portfolio-analytics.tsx"),
    route("news", "routes/news.tsx"),
    route("calendar", "routes/calendar.tsx"),
    // Notion-style trading journals: the main one, all of them as cards, and one by its id.
    route("journals", "routes/journals.tsx"),
    route("journals/all", "routes/journals-all.tsx"),
    route("journals/:id", "routes/journal.tsx"),
    // User management, for administrators only.
    route("admin", "routes/admin.tsx"),
    // Community (routes/community*.tsx) waits for the community service; see the community-service branch.
  ]),
] satisfies RouteConfig;
