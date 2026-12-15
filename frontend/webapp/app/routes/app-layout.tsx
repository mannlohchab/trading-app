import { useEffect, useState } from "react";
import { Navigate, Outlet, useLocation } from "react-router";
import { AuthLoading } from "../components/AuthShell";
import { LandingPage } from "../components/landing/LandingPage";
import { Sidebar } from "../components/shell/Sidebar";
import { MenuIcon } from "../components/shell/icons";
import { ChatsProvider } from "../lib/ai/conversations";
import { authRedirect, useAuth } from "../lib/auth";

const COLLAPSED_KEY = "ai.sidebar.collapsed";

/**
 * Signed-in shell: the sidebar (chats, terminal, backtest results) and the page beside it.
 * A signed-out visitor to / sees the public landing page instead; every other page sends them to /login.
 */
export default function AppLayout() {
  const { user, ready } = useAuth();
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const location = useLocation();

  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem(COLLAPSED_KEY) === "1");
    } catch {
      /* storage unavailable */
    }
  }, []);
  useEffect(() => setDrawer(false), [location.pathname]);

  if (!ready) return <AuthLoading />;
  if (!user && location.pathname === "/") return <LandingPage />;
  const to = authRedirect(user);
  if (to) return <Navigate to={to} replace />;

  const toggle = () =>
    setCollapsed((v) => {
      try {
        localStorage.setItem(COLLAPSED_KEY, v ? "0" : "1");
      } catch {
        /* storage unavailable */
      }
      return !v;
    });

  return (
    <ChatsProvider>
      <div className="app-bg flex h-dvh gap-3 bg-ex-bg p-3 text-ex-text max-md:p-0">
        {/* Desktop: docked. Phones: a drawer over the page. */}
        <div className="hidden md:block">
          <Sidebar collapsed={collapsed} onToggle={toggle} onNavigate={() => {}} />
        </div>
        {drawer && (
          <div className="fixed inset-0 z-(--z-drawer) md:hidden">
            <button type="button" aria-label="Close menu" className="absolute inset-0 bg-black/50" onClick={() => setDrawer(false)} />
            <div className="relative h-full w-64">
              <Sidebar collapsed={false} onToggle={() => {}} onNavigate={() => setDrawer(false)} />
            </div>
          </div>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="glass flex h-12 shrink-0 items-center gap-2 border-b border-ex-border px-3 md:hidden">
            <button type="button" onClick={() => setDrawer(true)} aria-label="Open menu" className="flex size-8 items-center justify-center rounded-md hover:bg-ex-panel-2">
              <MenuIcon />
            </button>
            <img src="/terminal/img/icon.png" alt="" width={22} height={22} className="rounded-md" />
            <span className="font-display text-control font-semibold">TradingGurukul</span>
          </header>
          {/* Keyed by section so moving between areas plays the enter animation, switching chats does not. */}
          <main key={location.pathname.split("/")[1]} className="surface page-in min-h-0 flex-1 overflow-y-auto max-md:rounded-none max-md:shadow-none">
            <Outlet />
          </main>
        </div>
      </div>
    </ChatsProvider>
  );
}
