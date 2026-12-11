import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, loadEnv, type Plugin, type ProxyOptions } from "vite";

// Dev: proxy the API (and the market WebSocket) to elysia-backend so the browser stays
// same-origin and the Better Auth session cookie just works. Run `bun run dev` in
// ../../elysia-backend (port 4001), then `bun run dev` here.
// Point at another backend with API_PROXY_TARGET, e.g. the staging server.
// The terminal (public/terminal) calls /api/v1/terminal/… and streams over /api/v1/terminal/ws;
// both are covered by the "/api" prefix below (Vite matches proxy contexts by prefix and the
// shared `ws: true` applies to upgrades), so they reach the backend unchanged.
// Its files live in public/terminal and are served at /terminal/ (`terminalPage` below in dev, nginx in
// production); the AI home page and the other routes of the app are served from the site root.

/** Dev: serves the terminal (public/terminal) at /terminal/, as nginx does in production. */
const terminalPage: Plugin = {
  name: "terminal-page",
  apply: "serve",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const url = req.url ?? "/";
      const q = url.indexOf("?");
      const pathname = q === -1 ? url : url.slice(0, q);
      const search = q === -1 ? "" : url.slice(q);
      if (pathname === "/terminal") {
        res.statusCode = 301;
        res.setHeader("Location", "/terminal/" + search);
        res.end();
        return;
      }
      if (pathname === "/terminal/") req.url = `/terminal/index.html${search}`;
      next();
    });
  },
};

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), ""), ...process.env };
  const target = (env.API_PROXY_TARGET || "http://127.0.0.1:4001").replace(/\/+$/, "");
  const remote = !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(target);

  const proxy: ProxyOptions = {
    target,
    ws: true,
    // A remote backend only trusts its own origin, so present the request as coming from it.
    // Locally, add http://localhost:5173 to the backend's AUTH_TRUSTED_ORIGINS instead.
    changeOrigin: remote,
    secure: true,
    configure: remote
      ? (p) => {
          const origin = new URL(target).origin;
          p.on("proxyReq", (req) => {
            if (req.getHeader("origin")) req.setHeader("origin", origin);
          });
          p.on("proxyReqWs", (req) => {
            if (req.getHeader("origin")) req.setHeader("origin", origin);
          });
        }
      : undefined,
  };

  return {
    plugins: [terminalPage, tailwindcss(), reactRouter()],
    resolve: {
      tsconfigPaths: true,
    },
    server: {
      proxy: {
        "/api": proxy,
        "/health": { target, changeOrigin: remote },
      },
    },
  };
});
