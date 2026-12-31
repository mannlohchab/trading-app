// The Mono style's sidebar: a plain column on the window colour with a header, a search field,
// 28px rows in collapsible groups, and the account row at the bottom. Graphite keeps Sidebar.tsx.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { displayName, useAuth } from "../../lib/auth";
import { startTour } from "../../lib/tour";
import { useTradingStore } from "../../lib/trading-store";
import { Logo } from "../Logo";
import { MarketPicker } from "../MarketPicker";
import { AppearanceDialog } from "../ui/AppearanceDialog";
import { useDismiss } from "../ui/dismiss";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu";
import { NAV } from "./Sidebar";

const GROUPS: { label?: string; paths: string[] }[] = [
  { paths: ["/home", "/market", "/chart"] },
  { label: "Practice", paths: ["/backtests", "/portfolio", "/journals"] },
  { label: "Updates", paths: ["/news", "/calendar"] },
];

const icon = (d: ReactNode) => (
  <svg viewBox="0 0 24 24" className="size-4 shrink-0 text-ex-muted" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {d}
  </svg>
);

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

const Key = ({ children }: { children: ReactNode }) => (
  <span className="flex size-4 items-center justify-center rounded bg-ex-border text-tiny font-medium leading-none text-ex-muted">{children}</span>
);

export function MonoSidebar({
  activePath,
  collapsed,
  onToggle,
}: {
  activePath: string | undefined;
  collapsed: boolean;
  /** Absent on narrow screens, which always show the rail. */
  onToggle?: () => void;
}) {
  const navigate = useNavigate();
  const { setSymbol } = useTradingStore();
  const [search, setSearch] = useState(false);
  const [appearance, setAppearance] = useState(false);
  const [closed, setClosed] = useState<string[]>([]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "k") return;
      e.preventDefault();
      setSearch(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const row = `flex h-7 w-full shrink-0 items-center gap-2 overflow-hidden rounded-md pl-1.5 pr-2 text-label hover:bg-[var(--mono-active)] ${collapsed ? "justify-center pr-1.5" : ""}`;

  return (
    <nav aria-label="Main" className={`sidebar mono-ui relative z-30 flex shrink-0 flex-col px-1 py-2 transition-[width] duration-300 ease-(--ease-out) ${collapsed ? "w-[56px]" : "w-[204px]"}`}>
      <div className={`flex shrink-0 items-center gap-1 px-2 ${collapsed ? "flex-col" : "h-11"}`}>
        <Link to="/home" viewTransition aria-label="TradingGurukul home" className={`flex h-8 min-w-0 items-center gap-2 rounded-md px-1.5 hover:bg-[var(--mono-active)] ${collapsed ? "" : "grow"}`}>
          <Logo className="h-4 w-auto shrink-0" title="" />
          {!collapsed && <span className="truncate text-label font-[440] text-ex-text">TradingGurukul</span>}
        </Link>
        {onToggle && (
          <button type="button" onClick={onToggle} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} title={collapsed ? "Expand sidebar" : "Collapse sidebar"} className="grid size-7 shrink-0 place-items-center rounded-md hover:bg-[var(--mono-active)]">
            {icon(
              <>
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <path d="M9 3v18" />
              </>,
            )}
          </button>
        )}
      </div>

      <div className="shrink-0 px-2 pt-1.5">
        <button
          type="button"
          onClick={() => setSearch(true)}
          aria-label="Search symbols"
          title={collapsed ? "Search" : undefined}
          className={`flex h-7 w-full items-center gap-2 rounded-md px-1.5 ${collapsed ? "justify-center hover:bg-[var(--mono-active)]" : "cursor-text border border-ex-border bg-ex-panel"}`}
        >
          {icon(
            <>
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </>,
          )}
          {!collapsed && (
            <>
              <span className="grow text-left text-label text-ex-muted">Search</span>
              <span className="flex gap-0.5">
                <Key>{isMac ? "⌘" : "^"}</Key>
                <Key>K</Key>
              </span>
            </>
          )}
        </button>
      </div>

      <div className="no-scrollbar flex min-h-0 grow flex-col gap-4 overflow-y-auto px-2 pt-4">
        {GROUPS.map((group, g) => {
          const shut = !collapsed && !!group.label && closed.includes(group.label);
          return (
            <div key={g} className="flex flex-col gap-0.5">
              {group.label && !collapsed && (
                <button
                  type="button"
                  aria-expanded={!shut}
                  onClick={() => setClosed((c) => (shut ? c.filter((x) => x !== group.label) : [...c, group.label!]))}
                  className="mb-1.5 flex h-4 items-center px-1.5 text-label text-ex-muted hover:text-ex-text-2"
                >
                  {group.label}
                  <svg viewBox="0 0 24 24" className={`size-3.5 transition-transform ${shut ? "-rotate-90" : ""}`} fill="currentColor" aria-hidden>
                    <path d="m7 10 5 5 5-5Z" />
                  </svg>
                </button>
              )}
              {group.label && collapsed && <span aria-hidden className="mx-auto mb-1.5 h-px w-4 bg-ex-border" />}
              {!shut &&
                group.paths.map((path) => {
                  const item = NAV.find((n) => n.to === path)!;
                  const active = path === activePath;
                  return (
                    <Link
                      key={path}
                      to={path}
                      viewTransition
                      aria-current={active ? "page" : undefined}
                      title={collapsed ? item.label : item.hint}
                      className={`${row} ${active ? "bg-[var(--mono-active)] font-[440] text-ex-text" : "text-ex-text-2"} [&>svg]:size-4 [&>svg]:stroke-2 ${active ? "" : "[&>svg]:text-ex-muted"}`}
                    >
                      {item.icon}
                      {!collapsed && <span className="truncate">{item.label}</span>}
                    </Link>
                  );
                })}
            </div>
          );
        })}
      </div>

      <div className="flex shrink-0 flex-col gap-2 px-2 pt-4">
        <button type="button" onClick={() => setAppearance(true)} title={collapsed ? "Themes" : undefined} aria-label="Themes" className={`${row} text-ex-text-2`}>
          {icon(
            <>
              <path d="M12 22a10 10 0 1 1 10-10c0 2.8-2.2 3.5-4 3.5h-2a2 2 0 0 0-1.5 3.3c.7 1 .2 3.2-2.5 3.2Z" />
              <circle cx="7.5" cy="11.5" r=".6" />
              <circle cx="10.5" cy="7.5" r=".6" />
              <circle cx="15.5" cy="8" r=".6" />
            </>,
          )}
          {!collapsed && <span>Themes</span>}
        </button>
        <Account collapsed={collapsed} />
      </div>

      <MarketPicker
        open={search}
        onClose={() => setSearch(false)}
        onPick={(symbol) => {
          setSymbol(symbol);
          navigate("/chart");
        }}
      />
      <AppearanceDialog open={appearance} onClose={() => setAppearance(false)} />
    </nav>
  );
}

function Account({ collapsed }: { collapsed: boolean }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), [ref]);
  if (!user) return null;
  const name = displayName(user);

  return (
    <div ref={ref} data-tour="account" className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Account"
        onClick={() => setOpen((o) => !o)}
        className={`flex h-8 w-full items-center gap-2 rounded-md px-1.5 hover:bg-[var(--mono-active)] ${collapsed ? "justify-center" : ""}`}
      >
        <span className="relative grid size-4 shrink-0 place-items-center rounded-full bg-ex-text text-[9px] font-semibold leading-none text-ex-bg">
          {name.slice(0, 1).toUpperCase()}
          <span aria-hidden className="absolute -bottom-0.5 -right-0.5 size-1.5 rounded-full bg-ex-up ring-1 ring-ex-sidebar" />
        </span>
        {!collapsed && (
          <>
            <span className="min-w-0 grow truncate text-left text-label font-[440] text-ex-text">{name}</span>
            {icon(<path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="2.6" />)}
          </>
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
            label="Log out"
            onSelect={async () => {
              setOpen(false);
              await logout();
              if (import.meta.env.VITE_LANDING_AT_ROOT === "false") navigate("/login", { replace: true });
              else window.location.assign("/");
            }}
          />
        </Menu>
      )}
    </div>
  );
}
