// Every signed-in page: the landing-style particle background, the sidebar, the page, and the
// floating AI bubble. The providers live here
// so market data, toasts and the AI conversation survive page changes (the AI can move the user to
// the chart mid-reply and keep streaming).
import { Navigate, Outlet, useLocation } from "react-router";
import { AuthLoading } from "../components/AuthShell";
import { AppBackground } from "../components/bg/AppBackground";
import { AiActionCue } from "../components/shell/AiActionCue";
import { AiBubble } from "../components/shell/AiBubble";
import { ProductTour } from "../components/shell/ProductTour";
import { Sidebar } from "../components/shell/Sidebar";
import { ToastProvider } from "../components/ui/Toast";
import { AiChatProvider } from "../lib/ai-chat";
import { authRedirect, useAuth } from "../lib/auth";
import { TradingStoreProvider } from "../lib/trading-store";

export default function AppLayout() {
  const { user, ready } = useAuth();
  // The Mono style frames every page except the chart, which needs the room.
  const framed = useLocation().pathname.replace(/\/+$/, "") !== "/chart";
  if (!ready) return <AuthLoading />;
  const redirect = authRedirect(user);
  if (redirect) return <Navigate to={redirect} replace />;

  return (
    <ToastProvider>
      <TradingStoreProvider>
        <AiChatProvider>
          {/* isolate: the particle field paints above the window colour but under every page */}
          <div data-framed={framed || undefined} className="app-shell relative isolate flex h-dvh min-h-0 overflow-hidden bg-ex-bg">
            <AppBackground />
            <Sidebar />
            <main className="relative min-w-0 flex-1 overflow-hidden">
              <Outlet />
            </main>
          </div>
          <AiBubble />
          <AiActionCue />
          <ProductTour />
        </AiChatProvider>
      </TradingStoreProvider>
    </ToastProvider>
  );
}
