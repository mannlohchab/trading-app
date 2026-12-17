// The sidebar's "Chats": every AI conversation, newest first (the AI home's, each page's, and the
// ones made before pages had their own chats, in the mobile app too). Picking one opens it on the
// AI home. Searchable, loads more on scroll, and each chat can be renamed or deleted.
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { aiErrorMessage, deleteConversation, listAllConversations, renameConversation, type Conversation } from "../../lib/api/ai";
import { useAiActions, useAiChat } from "../../lib/ai-chat";
import { useDismiss } from "../ui/dismiss";
import { Menu, MenuItem } from "../ui/Menu";
import { useToast } from "../ui/Toast";

const titleOf = (c: Conversation) => c.title?.trim() || "New chat";

export function SidebarChats() {
  const { conversationId, busy, page } = useAiChat();
  const { openConversation, forget } = useAiActions();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [items, setItems] = useState<Conversation[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const loadingMore = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const res = await listAllConversations();
      setItems(res.conversations);
      setNext(res.nextBefore && res.conversations.length >= 40 ? res.nextBefore : null);
      setError(null);
    } catch (e) {
      setError(aiErrorMessage(e));
    }
  }, []);

  // A new chat appears once its first message is sent, and gets its title after the reply.
  useEffect(() => {
    if (!busy) void refresh();
  }, [refresh, conversationId, busy]);

  const loadMore = useCallback(async () => {
    if (!next || loadingMore.current) return;
    loadingMore.current = true;
    try {
      const res = await listAllConversations({ before: next });
      setItems((prev) => {
        const seen = new Set(prev?.map((c) => c.id));
        return [...(prev ?? []), ...res.conversations.filter((c) => !seen.has(c.id))];
      });
      setNext(res.nextBefore && res.conversations.length >= 40 ? res.nextBefore : null);
    } catch (e) {
      setError(aiErrorMessage(e));
    } finally {
      loadingMore.current = false;
    }
  }, [next]);

  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = end.current;
    if (!el || !next) return;
    const io = new IntersectionObserver((entries) => entries[0]?.isIntersecting && void loadMore());
    io.observe(el);
    return () => io.disconnect();
  }, [next, loadMore, items?.length]);

  const open = (c: Conversation) => {
    openConversation(c.id, "home");
    if (!pathname.startsWith("/home")) navigate("/home", { viewTransition: true });
  };

  const rename = async (c: Conversation) => {
    const title = window.prompt("Rename chat", titleOf(c))?.trim();
    if (!title || title === c.title) return;
    try {
      await renameConversation(c.id, title.slice(0, 200));
      setItems((prev) => prev?.map((x) => (x.id === c.id ? { ...x, title: title.slice(0, 200) } : x)) ?? null);
    } catch (e) {
      toast({ title: "Couldn't rename the chat", description: aiErrorMessage(e), tone: "error" });
    }
  };

  const remove = async (c: Conversation) => {
    if (!window.confirm(`Delete "${titleOf(c)}"? This can't be undone.`)) return;
    try {
      await deleteConversation(c.id);
      forget(c.id);
      setItems((prev) => prev?.filter((x) => x.id !== c.id) ?? null);
    } catch (e) {
      toast({ title: "Couldn't delete the chat", description: aiErrorMessage(e), tone: "error" });
    }
  };

  const q = query.trim().toLowerCase();
  const shown = q ? (items ?? []).filter((c) => titleOf(c).toLowerCase().includes(q)) : items ?? [];
  const activeId = page === "home" ? conversationId : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col border-t border-fg/[0.05] px-3 pt-3">
      <div className="flex items-center justify-between px-1 pb-1.5">
        <span className="text-micro font-semibold uppercase tracking-[0.06em] text-ex-muted">Chats</span>
      </div>
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search chats"
        aria-label="Search chats"
        className="mb-1.5 h-8 w-full rounded-lg border border-fg/[0.08] bg-fg/[0.03] px-2.5 text-label text-ex-text outline-none placeholder:text-ex-muted focus:border-ex-accent"
      />
      <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-2">
        {error && !items?.length && (
          <p className="px-1 py-1 text-label text-ex-down">
            {error}{" "}
            <button type="button" className="underline" onClick={() => void refresh()}>
              Retry
            </button>
          </p>
        )}
        {!items && !error && <p className="px-1 py-1 text-label text-ex-muted">Loading chats…</p>}
        {items && !shown.length && <p className="px-1 py-1 text-label text-ex-muted">{q ? "No chats match." : "No chats yet."}</p>}
        <ul className="flex flex-col gap-px">
          {shown.map((c) => (
            <ChatRow key={c.id} chat={c} active={c.id === activeId} onOpen={() => open(c)} onRename={() => void rename(c)} onDelete={() => void remove(c)} />
          ))}
        </ul>
        {!q && next && <div ref={end} className="h-6" aria-hidden />}
      </div>
    </div>
  );
}

function ChatRow({ chat, active, onOpen, onRename, onDelete }: { chat: Conversation; active: boolean; onOpen: () => void; onRename: () => void; onDelete: () => void }) {
  const [menu, setMenu] = useState(false);
  const ref = useRef<HTMLLIElement>(null);
  useDismiss(menu, () => setMenu(false), [ref]);
  return (
    <li ref={ref} className="group relative">
      <button
        type="button"
        onClick={onOpen}
        title={titleOf(chat)}
        className={`flex h-8 w-full items-center rounded-lg pl-2.5 pr-8 text-left text-label ${
          active ? "bg-fg/[0.07] font-medium text-ex-text" : "text-ex-text-2 hover:bg-fg/[0.05] hover:text-ex-text"
        }`}
      >
        <span className="truncate">{titleOf(chat)}</span>
      </button>
      <button
        type="button"
        aria-label={`Options for ${titleOf(chat)}`}
        aria-haspopup="menu"
        aria-expanded={menu}
        onClick={() => setMenu((m) => !m)}
        className={`absolute right-1 top-1 grid size-6 place-items-center rounded-md text-ex-muted hover:bg-fg/[0.08] hover:text-ex-text ${menu ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"}`}
      >
        <svg viewBox="0 0 24 24" className="size-4" fill="currentColor" aria-hidden>
          <circle cx="6" cy="12" r="1.6" />
          <circle cx="12" cy="12" r="1.6" />
          <circle cx="18" cy="12" r="1.6" />
        </svg>
      </button>
      {menu && (
        <Menu label="Chat options" align="bottom-end" className="w-40">
          <MenuItem label="Rename" onSelect={() => { setMenu(false); onRename(); }} />
          <MenuItem label="Delete" tone="danger" onSelect={() => { setMenu(false); onDelete(); }} />
        </Menu>
      )}
    </li>
  );
}
