import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, loadEnv, type Plugin, type ProxyOptions } from "vite";

// Dev: proxy the API (and the market WebSocket) to elysia-backend so the browser stays
// same-origin and the Better Auth session cookie just works. Run `bun run dev` in
// ../../elysia-backend (port 4001), then `bun run dev` here.
// Point at another backend with API_PROXY_TARGET, e.g. the staging server.
// The vendored MWS Charts app (public/mws) calls /api/v1/mws/… and streams over /api/v1/mws/ws;
// both are covered by the "/api" prefix below (Vite matches proxy contexts by prefix and the
// shared `ws: true` applies to upgrades), so they reach the backend unchanged.
// Its own files need no proxy: Vite serves public/mws/*, and `mwsStaticIndex` below turns the
// directory URL /mws/ into /mws/index.html (nginx does the same in production).

/** Serves the vendored MWS Charts app at /mws/ in dev: Vite only matches public files by
 * exact path, so the bare directory URL would otherwise fall through to the SPA's 404. */
const mwsStaticIndex: Plugin = {
  name: "mws-static-index",
  apply: "serve",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const [pathname, query = ""] = (req.url ?? "").split("?");
      if (pathname === "/mws") {
        res.statusCode = 301;
        res.setHeader("Location", `/mws/${query ? `?${query}` : ""}`);
        res.end();
        return;
      }
      if (pathname === "/mws/") req.url = `/mws/index.html${query ? `?${query}` : ""}`;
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
    plugins: [mwsStaticIndex, tailwindcss(), reactRouter()],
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
