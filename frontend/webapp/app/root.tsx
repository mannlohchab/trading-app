import {
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
} from "react-router";

import type { Route } from "./+types/root";
import { AuthProvider } from "./lib/auth";
import { useSpotlightTracking } from "./lib/motion";
import { THEME_BOOT_SCRIPT, watchSystemTheme } from "./lib/theme";
import { useEffect } from "react";
import "./app.css";

export const links: Route.LinksFunction = () => [
  { rel: "icon", href: "/favicon.ico", sizes: "any" },
  { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
];

export function Layout({ children }: { children: React.ReactNode }) {
  return (
    // The boot script sets data-theme before React loads, so React must not "fix" it on hydration.
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="theme-color" content="#0b0b0d" />
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

/** In the page before the app's scripts arrive (e.g. coming back from a replay session), in place of a blank screen. */
export function HydrateFallback() {
  return (
    <main role="status" className="flex min-h-dvh items-center justify-center bg-ex-bg text-body text-ex-muted">
      Loading…
    </main>
  );
}

export default function App() {
  useSpotlightTracking();
  useEffect(() => watchSystemTheme(), []);
  return (
    <AuthProvider>
      <Outlet />
    </AuthProvider>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let message = "Something went wrong";
  let details = "An unexpected error occurred.";
  let stack: string | undefined;

  if (isRouteErrorResponse(error)) {
    message = error.status === 404 ? "Page not found" : "Error";
    details =
      error.status === 404
        ? "The requested page could not be found."
        : error.statusText || details;
  } else if (import.meta.env.DEV && error && error instanceof Error) {
    details = error.message;
    stack = error.stack;
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-ex-bg px-4">
      <div className="w-full max-w-lg rounded-md border border-ex-border bg-ex-panel p-6 shadow-xl shadow-ex-shade/60">
        <p className="text-micro font-semibold uppercase tracking-wide text-ex-muted">TradingGurukul</p>
        <h1 className="mt-1 text-price font-semibold text-ex-text">{message}</h1>
        <p className="mt-2 text-body text-ex-muted">{details}</p>
        <div className="mt-5 flex gap-2">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="h-8 rounded bg-ex-accent px-3 text-body font-medium text-ex-on-accent hover:bg-ex-accent-hover"
          >
            Reload
          </button>
          <a href="/home" className="flex h-8 items-center rounded border border-ex-border-strong px-3 text-body font-medium text-ex-text hover:bg-ex-panel-2">
            Back to TradingGurukul
          </a>
        </div>
        {stack && (
          <pre className="mt-5 max-h-64 overflow-auto rounded bg-ex-panel-2 p-3 text-label text-ex-muted">
            <code>{stack}</code>
          </pre>
        )}
      </div>
    </main>
  );
}
