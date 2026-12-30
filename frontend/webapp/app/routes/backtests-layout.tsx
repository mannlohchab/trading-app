// The frame of Backtest → Replay: title, the Replay / Strategy lab switch and the tab bar
// (Dashboard, Sessions, Trades, Analytics) over whichever tab is open.
import { Link, Outlet, useLocation, useNavigate } from "react-router";
import { MonoFrame } from "../components/shell/MonoFrame";
import { Segmented } from "../components/shell/Page";
import { Aurora } from "../components/ui/Aurora";
import { useStyle } from "../lib/theme";

const TABS = [
  { to: "/backtests", label: "Dashboard", path: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z" },
  { to: "/backtests/sessions", label: "Sessions", path: "M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" },
  { to: "/backtests/trades", label: "Trades", path: "M6 4h12v16H6zM9 9h6M9 13h6M9 17h3" },
  { to: "/backtests/analytics", label: "Analytics", path: "M4 4v16h16M8 16v-5M12 16V8M16 16v-7" },
] as const;

export default function BacktestsLayout() {
  const navigate = useNavigate();
  const path = useLocation().pathname.replace(/\/+$/, "");
  const mono = useStyle() === "mono";
  // Anything else under /backtests is a session's own page.
  const active = TABS.find((t) => t.to === path)?.to ?? "/backtests/sessions";
  const modeSwitch = (
    <Segmented
        label="Backtest mode"
        value="replay"
        options={[
          { id: "replay", label: "Replay" },
          { id: "lab", label: "Strategy lab" },
        ]}
        onChange={(next) => next === "lab" && navigate("/backtest", { viewTransition: true })}
      />
  );

  if (mono) {
    return (
      <MonoFrame
        title="Backtest"
        icon="backtest"
        className="backtests h-full"
        actions={modeSwitch}
        tabs={
          <nav aria-label="Replay sections" className="flex gap-1 overflow-x-auto">
            {TABS.map((t) => (
              <Link key={t.to} to={t.to} aria-current={active === t.to ? "page" : undefined} className="mono-tab">
                {t.label}
              </Link>
            ))}
          </nav>
        }
      >
        <div className="mono-body">
          <Outlet />
        </div>
      </MonoFrame>
    );
  }

  return (
    <div className="backtests relative h-full overflow-y-auto">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[300px]">
        <Aurora intensity="soft" />
      </div>
      <div className="relative z-10 mx-auto max-w-[1320px] px-8 pb-28 pt-8 max-md:px-4">
        <header className="flex flex-wrap items-center gap-4">
          <h1 className="reveal text-shine mr-auto font-display text-title font-semibold tracking-[-0.018em]">Backtest Replay</h1>
          {modeSwitch}
        </header>
        <nav aria-label="Replay sections" className="lg lg--strong lg-rim relative mt-4 flex w-fit max-w-full gap-1 overflow-x-auto rounded-full p-1 max-sm:gap-0">
          {TABS.map((t) => (
            <Link key={t.to} to={t.to} aria-current={active === t.to ? "page" : undefined} className={`press flex h-9 shrink-0 items-center gap-2 rounded-full px-4 text-body max-sm:px-2 max-sm:text-label ${active === t.to ? "bg-fg/[0.12] font-medium text-ex-text" : "text-ex-muted hover:text-ex-text"}`}>
              <svg className="max-sm:hidden" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d={t.path} />
              </svg>
              {t.label}
            </Link>
          ))}
        </nav>
        <div className="mt-5">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
