// The app's left sidebar: a translucent macOS-style column with the pages and the account menu.
// Collapses to an icon rail (remembered in this browser).
import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { displayName, useAuth } from "../../lib/auth";
import { Logo } from "../Logo";
import { useDismiss } from "../ui/dismiss";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu";
import { AppearanceDialog } from "../ui/AppearanceDialog";
import { useStyle } from "../../lib/theme";
import { startTour } from "../../lib/tour";
import { MonoSidebar } from "./MonoSidebar";

const COLLAPSED_KEY = "app.sidebarCollapsed";

const icon = (d: ReactNode) => (
  <svg viewBox="0 0 24 24" className="size-[17px] shrink-0" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {d}
  </svg>
);

export const NAV: { to: string; label: string; icon: ReactNode; hint: string }[] = [
  {
    to: "/home",
    label: "TradingGurukul AI",
    hint: "Ask, learn, and let the AI drive your charts",
    icon: icon(
      <>
        <path d="M12 3c.6 4.8 3.2 7.4 8 8-4.8.6-7.4 3.2-8 8-.6-4.8-3.2-7.4-8-8 4.8-.6 7.4-3.2 8-8Z" />
        <path d="M19 3v3M17.5 4.5h3" />
      </>,
    ),
  },
  {
    to: "/market",
    label: "Market",
    hint: "Forex and crypto prices",
    icon: icon(
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z" />
      </>,
    ),
  },
  {
    to: "/chart",
    label: "Chart",
    hint: "Trading terminal",
    icon: icon(
      <>
        <path d="M4 20V4M4 20h16" />
        <path d="M8 14v3M8 9v2M12 11v5M12 6v2M16 13v2M16 7v3" />
        <rect x="7" y="11" width="2" height="3" rx=".5" />
        <rect x="11" y="8" width="2" height="3" rx=".5" />
        <rect x="15" y="10" width="2" height="3" rx=".5" />
      </>,
    ),
  },
  {
    to: "/backtests",
    label: "Backtest",
    hint: "Build, test and analyze strategies",
    icon: icon(
      <>
        <path d="M4 19.5h16" />
        <path d="M5 15.5 9 11l3 2.5L19 6" />
        <path d="M15.5 6H19v3.5" />
        <circle cx="5" cy="15.5" r="1.2" fill="currentColor" stroke="none" />
        <circle cx="9" cy="11" r="1.2" fill="currentColor" stroke="none" />
        <circle cx="12" cy="13.5" r="1.2" fill="currentColor" stroke="none" />
      </>,
    ),
  },
  {
    to: "/portfolio",
    label: "Portfolio",
    hint: "Positions, orders and fills",
    icon: icon(
      <>
        <rect x="3" y="7" width="18" height="13" rx="2.5" />
        <path d="M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7M3 12h18" />
      </>,
    ),
  },
  {
    to: "/journals",
    label: "Journal",
    hint: "Your trades with screenshots and lessons",
    icon: icon(
      <>
        <path d="M6 3.5h11.5a1 1 0 0 1 1 1v15a1 1 0 0 1-1 1H6a1.5 1.5 0 0 1-1.5-1.5v-14A1.5 1.5 0 0 1 6 3.5Z" />
        <path d="M8.5 3.5v17M11.5 8h4M11.5 11.5h4" />
      </>,
    ),
  },
  {
    to: "/news",
    label: "News",
    hint: "Market headlines",
    icon: icon(
      <>
        <path d="M5 4h11a1 1 0 0 1 1 1v14a1 1 0 0 0 1 1H6a2 2 0 0 1-2-2V5a1 1 0 0 1 1-1Z" />
        <path d="M17 8h2a1 1 0 0 1 1 1v9a2 2 0 0 1-2 2M8 8h5M8 12h5M8 16h3" />
      </>,
    ),
  },
  {
    to: "/calendar",
    label: "Calendar",
    hint: "Economic events",
    icon: icon(
      <>
        <rect x="3.5" y="5" width="17" height="15" rx="2.5" />
        <path d="M3.5 10h17M8 3v4M16 3v4" />
      </>,
    ),
  },
];

/** Phones and narrow windows always get the icon rail. */
function useNarrow(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mql = window.matchMedia("(max-width: 767px)");
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    },
    () => window.matchMedia("(max-width: 767px)").matches,
    () => false,
  );
}

/** Height of a nav row (h-9) plus the gap between rows (gap-0.5). */
const ROW_STRIDE = 38;

export function Sidebar() {
  const { pathname } = useLocation();
  // The Strategy lab (/backtest) is part of the Backtest entry, which opens on Replay.
  const current = pathname === "/backtest" ? "/backtests" : pathname;
  const activeIndex = NAV.findIndex((n) => current === n.to || current.startsWith(`${n.to}/`));
  const [preferCollapsed, setCollapsed] = useState(() => typeof window !== "undefined" && window.localStorage.getItem(COLLAPSED_KEY) === "1");
  const narrow = useNarrow();
  const style = useStyle();
  const collapsed = preferCollapsed || narrow;
  const toggle = () =>
    setCollapsed((c) => {
      window.localStorage.setItem(COLLAPSED_KEY, c ? "0" : "1");
      return !c;
    });

  if (style === "mono") return <MonoSidebar activePath={NAV[activeIndex]?.to} collapsed={collapsed} onToggle={narrow ? undefined : toggle} />;

  return (
    <nav
      aria-label="Main"
      className={`sidebar relative z-30 flex shrink-0 flex-col border-r border-fg/[0.06] bg-gradient-to-b from-ex-sidebar to-ex-sidebar-2 transition-[width] duration-300 ease-(--ease-out) ${
        collapsed ? (narrow ? "w-[56px]" : "w-[68px]") : "w-[228px]"
      }`}
    >
      <div className={`flex h-16 items-center ${collapsed ? "justify-center" : "gap-2 pl-4 pr-3"}`}>
        <Link to="/home" viewTransition aria-label="TradingGurukul home" className="icon-nudge flex min-w-0 items-center gap-2.5 rounded-lg">
          <Logo className={collapsed ? "h-6 w-auto" : "h-7 w-auto"} title="" />
          {!collapsed && <span className="font-display text-[17px] font-semibold tracking-[-0.02em] text-ex-text">TradingGurukul</span>}
        </Link>
        {!narrow && (
          <button
            type="button"
            onClick={toggle}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className={`press icon-nudge grid size-7 place-items-center rounded-md text-ex-muted hover:bg-fg/[0.06] hover:text-ex-text ${collapsed ? "absolute -right-3.5 top-[18px] border border-fg/[0.08] bg-ex-panel-2 shadow-[0_4px_12px_-2px_color-mix(in_srgb,var(--color-ex-shade)_60%,transparent)]" : "ml-auto"}`}
          >
            <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
              <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
              <path d="M9.5 4.5v15" />
            </svg>
          </button>
        )}
      </div>

      <ul className={`relative mt-1 flex flex-col gap-0.5 ${collapsed ? "px-2.5" : "px-3"}`}>
        {/* The active page's pill: one element that springs from row to row. */}
        {activeIndex >= 0 && (
          <span
            aria-hidden
            className={`pointer-events-none absolute top-0 h-9 transition-transform duration-500 ease-(--ease-spring-soft) motion-reduce:transition-none ${
              collapsed ? "inset-x-2.5" : "inset-x-3"
            }`}
            style={{ transform: `translateY(${activeIndex * ROW_STRIDE}px)` }}
          >
            {/* .aurora-ring sets position: relative, so it can't sit on the absolute wrapper itself. */}
            <span className="lg aurora-ring block size-full rounded-[10px]" />
          </span>
        )}
        {NAV.map((item, i) => (
          <li key={item.to} className="reveal" style={{ "--i": i } as React.CSSProperties}>
            <Link
              to={item.to}
              aria-current={i === activeIndex ? "page" : undefined}
              viewTransition
              title={collapsed ? item.label : item.hint}
              className={`press press--soft icon-nudge group relative flex h-9 items-center gap-3 rounded-[10px] text-[13.5px] ${collapsed ? "justify-center" : "px-2.5"} ${
                i === activeIndex ? "font-medium text-ex-text [&>svg]:text-ex-glow" : "text-ex-text-2 hover:bg-fg/[0.05] hover:text-ex-text"
              }`}
            >
              {item.icon}
              {!collapsed && <span className="truncate">{item.label}</span>}
            </Link>
          </li>
        ))}
      </ul>

      <div className="mt-auto border-t border-fg/[0.05] p-3">
        <Account collapsed={collapsed} />
      </div>
    </nav>
  );
}

function Account({ collapsed }: { collapsed: boolean }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), [ref]);
  const [appearance, setAppearance] = useState(false);
  if (!user) return null;
  const name = displayName(user);

  return (
    <div ref={ref} data-tour="account" className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={`press press--soft group flex w-full items-center gap-2.5 rounded-xl p-1.5 text-left hover:bg-fg/[0.05] ${collapsed ? "justify-center" : ""}`}
      >
        <span className="relative grid size-8 shrink-0 place-items-center rounded-full bg-gradient-to-br from-ex-raised to-ex-panel-2 text-label font-semibold text-ex-text ring-1 ring-fg/10 transition-shadow duration-300 group-hover:shadow-[0_0_0_2px_rgba(255,138,61,0.35),0_0_16px_rgba(232,54,79,0.35)]">
          {name.slice(0, 1).toUpperCase()}
        </span>
        {!collapsed && (
          <span className="min-w-0 flex-1">
            <span className="block truncate text-body font-medium text-ex-text">{name}</span>
          </span>
        )}
      </button>
      {open && (
        <Menu label="Account" align="top-start" className="w-64">
          <div className="px-3 py-2" role="presentation">
            <div className="truncate text-body font-medium text-ex-text">{name}</div>
            <div className="truncate text-label text-ex-muted">{user.email}</div>
          </div>
          <MenuSeparator />
          {user.role === "ADMIN" && (
            <MenuItem
              label="Admin panel"
              onSelect={() => {
                setOpen(false);
                navigate("/admin");
              }}
            />
          )}
          <MenuItem
            label="Product tour"
            onSelect={() => {
              setOpen(false);
              startTour();
            }}
          />
          <MenuItem
            label="Appearance…"
            onSelect={() => {
              setOpen(false);
              setAppearance(true);
            }}
          />
          <MenuSeparator />
          <MenuItem
            label="Log out"
            onSelect={async () => {
              setOpen(false);
              await logout();
              // The landing site lives at "/" (a separate app); fall back to login inside this one.
              if (import.meta.env.VITE_LANDING_AT_ROOT === "false") navigate("/login", { replace: true });
              else window.location.assign("/");
            }}
          />
        </Menu>
      )}
      <AppearanceDialog open={appearance} onClose={() => setAppearance(false)} />
    </div>
  );
}
