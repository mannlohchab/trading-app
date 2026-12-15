import { type RouteConfig, index, layout, route } from "@react-router/dev/routes";

export default [
  route("login", "routes/login.tsx"),
  route("signup", "routes/signup.tsx"),
  route("verify-phone", "routes/verify-phone.tsx"),
  // Public, read-only share link for a backtest session.
  route("shared/:token", "routes/shared-backtest.tsx"),
  // Signed-in pages share the sidebar.
  layout("routes/app-layout.tsx", [
    index("routes/home.tsx"),
    route("c/:id", "routes/chat.tsx"),
    route("backtests", "routes/backtests.tsx"),
    route("backtests/new", "routes/backtest-new.tsx"),
    route("backtests/:id", "routes/backtest-detail.tsx"),
    route("calendar", "routes/calendar.tsx"),
  ]),
] satisfies RouteConfig;
