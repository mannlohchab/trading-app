import { useEffect, useRef, useState } from "react";
import { NavLink, useNavigate, useParams } from "react-router";
import { humanizeApiError, useAuth } from "../../lib/auth";
import { useChats } from "../../lib/ai/conversations";
import type { Conversation } from "../../lib/ai/api";
import { useTheme } from "../../lib/theme";
import { CalendarIcon, CloseIcon, LogoutIcon, MoonIcon, MoreIcon, PlusIcon, ResultsIcon, SearchIcon, SidebarIcon, SunIcon, TerminalIcon, UserIcon } from "./icons";

const navItem =
  "flex h-9 w-full items-center gap-2.5 rounded-xl px-2.5 text-control text-ex-text hover:bg-ex-panel-2 aria-[current=page]:bg-ex-panel-2 aria-[current=page]:font-medium";

export function Sidebar({ collapsed, onToggle, onNavigate }: { collapsed: boolean; onToggle: () => void; onNavigate: () => void }) {
  const { user, logout } = useAuth();
  const [theme, toggleTheme] = useTheme();
  const chats = useChats();
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const shown = query ? chats.items.filter((c) => (c.title ?? "New chat").toLowerCase().includes(query)) : chats.items;
  const label = (text: string) => (collapsed ? <span className="sr-only">{text}</span> : <span className="truncate">{text}</span>);

  return (
    <aside className={`flex h-full flex-col border-ex-border bg-ex-panel md:rounded-2xl md:border md:shadow-card ${collapsed ? "w-14" : "w-64"} transition-[width] duration-150`} aria-label="Sidebar">
      <div className={`flex h-14 shrink-0 items-center ${collapsed ? "justify-center" : "justify-between px-3"}`}>
        {!collapsed && (
          <NavLink to="/" onClick={onNavigate} className="flex items-center gap-2 text-control font-semibold text-ex-text">
            <img src="/terminal/img/icon.png" alt="" width={24} height={24} className="rounded-md" />
            TradingGurukul
          </NavLink>
        )}
        <button type="button" onClick={onToggle} title={collapsed ? "Expand sidebar" : "Collapse sidebar"} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} className="hidden size-8 items-center justify-center rounded-md text-ex-muted hover:bg-ex-panel-2 hover:text-ex-text md:flex">
          <SidebarIcon />
        </button>
        <button type="button" onClick={onNavigate} aria-label="Close menu" className="flex size-8 items-center justify-center rounded-md text-ex-muted hover:bg-ex-panel-2 md:hidden">
          <CloseIcon />
        </button>
      </div>

      <nav className="flex flex-col gap-0.5 px-2" aria-label="Main">
        <NavLink to="/" end onClick={onNavigate} title="New chat" className={navItem}>
          <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-ex-accent text-white">
            <PlusIcon size={13} />
          </span>
          {label("New chat")}
        </NavLink>
        <a href="/terminal/" title="Open terminal" className={navItem}>
          <TerminalIcon className="shrink-0 text-ex-muted" />
          {label("Open terminal")}
        </a>
        <NavLink to="/backtests" onClick={onNavigate} title="Backtest results" className={navItem}>
          <ResultsIcon className="shrink-0 text-ex-muted" />
          {label("Backtest results")}
        </NavLink>
        <NavLink to="/calendar" onClick={onNavigate} title="Calendar" className={navItem}>
          <CalendarIcon className="shrink-0 text-ex-muted" />
          {label("Calendar")}
        </NavLink>
      </nav>

      {!collapsed ? (
        <div className="mt-4 flex min-h-0 flex-1 flex-col px-2">
          <div className="flex items-center justify-between px-2.5 pb-1.5 text-micro font-semibold uppercase tracking-wide text-ex-muted">Chats</div>
          <label className="relative mb-1.5 block">
            <SearchIcon size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ex-muted" />
            <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search chats" aria-label="Search chats" className="h-8 w-full rounded-full border border-ex-border bg-ex-panel-2 pl-8 pr-2 text-body text-ex-text outline-none placeholder:text-ex-muted focus:border-ex-accent" />
          </label>
          <ChatList items={shown} filtered={!!query} onNavigate={onNavigate} />
        </div>
      ) : (
        <div className="flex-1" />
      )}

      <div className="flex flex-col gap-0.5 border-t border-ex-border p-2">
        <div className={`flex h-9 items-center gap-2.5 px-2.5 text-control text-ex-text ${collapsed ? "justify-center" : ""}`} title={user?.email}>
          <UserIcon className="shrink-0 text-ex-muted" />
          {label(user?.name || user?.email || "Account")}
        </div>
        <button type="button" onClick={toggleTheme} title={theme === "dark" ? "Light mode" : "Dark mode"} className={navItem}>
          {theme === "dark" ? <SunIcon className="shrink-0 text-ex-muted" /> : <MoonIcon className="shrink-0 text-ex-muted" />}
          {label(theme === "dark" ? "Light mode" : "Dark mode")}
        </button>
        <button type="button" onClick={() => void logout()} title="Sign out" className={navItem}>
          <LogoutIcon className="shrink-0 text-ex-muted" />
          {label("Sign out")}
        </button>
      </div>
    </aside>
  );
}

function ChatList({ items, filtered, onNavigate }: { items: Conversation[]; filtered: boolean; onNavigate: () => void }) {
  const chats = useChats();
  const bottom = useRef<HTMLDivElement>(null);

  // Load the next page when the end of the list scrolls into view.
  useEffect(() => {
    const el = bottom.current;
    if (!el || !chats.hasMore) return;
    const io = new IntersectionObserver((entries) => entries[0]?.isIntersecting && void chats.loadMore());
    io.observe(el);
    return () => io.disconnect();
  }, [chats.hasMore, chats.loadMore, items.length]);

  if (chats.loading) return <p className="px-2.5 py-2 text-body text-ex-muted">Loading chats…</p>;
  if (chats.error && !items.length)
    return (
      <p className="px-2.5 py-2 text-body text-ex-down" role="alert">
        {chats.error}{" "}
        <button type="button" onClick={() => void chats.refresh()} className="underline">
          Retry
        </button>
      </p>
    );
  if (!items.length) return <p className="px-2.5 py-2 text-body text-ex-muted">{filtered ? "No chats match." : "No chats yet. Ask something to start one."}</p>;

  return (
    <ul className="-mx-0.5 min-h-0 flex-1 overflow-y-auto px-0.5">
      {items.map((c) => (
        <ChatRow key={c.id} chat={c} onNavigate={onNavigate} />
      ))}
      <div ref={bottom} className="h-1" />
    </ul>
  );
}

function ChatRow({ chat, onNavigate }: { chat: Conversation; onNavigate: () => void }) {
  const chats = useChats();
  const navigate = useNavigate();
  const { id: activeId } = useParams();
  const [menu, setMenu] = useState(false);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(chat.title ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  const root = useRef<HTMLLIElement>(null);
  const title0 = chat.title || "New chat";
  const streaming = chats.streamingId === chat.id;

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setMenu(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menu]);

  const save = async () => {
    setEditing(false);
    const next = title.trim();
    if (!next || next === chat.title) return;
    try {
      await chats.rename(chat.id, next);
    } catch (err) {
      setProblem(humanizeApiError(err));
    }
  };
  const remove = async () => {
    setMenu(false);
    if (!window.confirm(`Delete “${title0}”? This can't be undone.`)) return;
    try {
      await chats.remove(chat.id);
      if (activeId === chat.id) navigate("/", { replace: true });
    } catch (err) {
      setProblem(humanizeApiError(err));
    }
  };

  if (editing)
    return (
      <li className="px-1 py-0.5">
        <input autoFocus value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} onBlur={() => void save()} onKeyDown={(e) => { if (e.key === "Enter") void save(); if (e.key === "Escape") setEditing(false); }} aria-label="Chat title" className="h-8 w-full rounded-md border border-ex-accent bg-transparent px-2 text-body text-ex-text outline-none" />
      </li>
    );

  return (
    <li ref={root} className="group relative">
      <NavLink to={`/c/${chat.id}`} onClick={onNavigate} title={problem ?? title0} className="flex h-8 items-center gap-2 rounded-xl pl-2.5 pr-8 text-body text-ex-text hover:bg-ex-panel-2 aria-[current=page]:bg-ex-panel-2 aria-[current=page]:font-medium">
        <span className="truncate">{title0}</span>
        {streaming && <span className="size-1.5 shrink-0 rounded-full bg-ex-accent pulse-soft" role="status" aria-label="Answering" />}
        {problem && <span className="size-1.5 shrink-0 rounded-full bg-ex-down" aria-label={problem} />}
      </NavLink>
      <button type="button" onClick={() => setMenu((v) => !v)} aria-label={`Options for ${title0}`} aria-expanded={menu} className="absolute right-1 top-1 flex size-6 items-center justify-center rounded text-ex-muted opacity-0 hover:bg-ex-hover hover:text-ex-text focus:opacity-100 group-hover:opacity-100 aria-expanded:opacity-100">
        <MoreIcon size={14} />
      </button>
      {menu && (
        <div role="menu" className="absolute right-1 top-8 z-(--z-menu) w-32 rounded-md border border-ex-border-strong bg-ex-panel-2 p-1 shadow-lg shadow-black/30">
          <button role="menuitem" type="button" onClick={() => { setMenu(false); setTitle(chat.title ?? ""); setEditing(true); }} className="flex h-8 w-full items-center rounded px-2 text-body text-ex-text hover:bg-ex-hover">
            Rename
          </button>
          <button role="menuitem" type="button" onClick={() => void remove()} className="flex h-8 w-full items-center rounded px-2 text-body text-ex-down hover:bg-ex-hover">
            Delete
          </button>
        </div>
      )}
    </li>
  );
}
