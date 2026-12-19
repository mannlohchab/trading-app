import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { DockTool } from "../lib/layout";
import type { TerminalPanels } from "../lib/terminal-bridge/bridge";
import { useThemePreference } from "../lib/theme";
import { useDismiss } from "./ui/dismiss";
import { Icon } from "./ui/Icon";
import { IconButton } from "./ui/IconButton";
import { Menu } from "./ui/Menu";
import { Separator } from "./ui/Separator";
import { ThemeSwitcher } from "./ui/ThemeSwitcher";

/** Tools of our charting terminal, opened inside it (right panel or bottom tab), not in the page's dock. */
export type TerminalTool = "details" | "calendar" | "news" | "screener" | "script";
const BOTTOM_TOOLS: ReadonlySet<TerminalTool> = new Set(["screener", "script"]);
export const isTerminalBottomTool = (tool: TerminalTool) => BOTTOM_TOOLS.has(tool);

interface RightDockProps {
  orderOpen: boolean;
  onToggleOrder: () => void;
  aiOpen: boolean;
  onToggleAi: () => void;
  blotterOpen: boolean;
  onToggleBlotter: () => void;
  dockTool: DockTool | null;
  onToggleTool: (tool: DockTool) => void;
  onShowShortcuts: () => void;
  /** What the terminal has open, to light its buttons. */
  terminalPanels: TerminalPanels;
  onTerminalTool: (tool: TerminalTool) => void;
}

function DockButton({
  active,
  label,
  shortcut,
  onClick,
  children,
}: {
  active: boolean;
  label: string;
  shortcut?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <IconButton label={label} shortcut={shortcut} active={active} size="xl" tooltip="left" glass onClick={onClick}>
      <Icon size={26} strokeWidth={1.5}>
        {children}
      </Icon>
    </IconButton>
  );
}

/** Light / Auto / Dark from the chart, without leaving it: the same switch as the account menu.
 *  The menu is portaled to the page so the chart iframe cannot cover it or steal the click. */
function ThemeDockButton() {
  const pref = useThemePreference();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  useDismiss(open, () => setOpen(false), [ref, menuRef]);
  useLayoutEffect(() => {
    if (!open) {
      setAnchor(null);
      return;
    }
    const place = () => {
      const box = ref.current?.getBoundingClientRect();
      if (!box) return;
      setAnchor({ left: box.left, top: box.top, width: box.width, height: box.height });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <IconButton
        label="Appearance"
        size="xl"
        tooltip={open ? false : "left"}
        glass
        active={open}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon size={22} strokeWidth={1.5}>
          {pref === "light" ? (
            <>
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4" />
            </>
          ) : pref === "dark" ? (
            <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" />
          ) : (
            <>
              <rect x="3" y="4.5" width="18" height="12" rx="2" />
              <path d="M9 20h6M12 16.5V20" />
            </>
          )}
        </Icon>
      </IconButton>
      {open &&
        anchor &&
        createPortal(
          <div
            ref={menuRef}
            className="fixed z-(--z-menu)"
            style={{ left: anchor.left, top: anchor.top, width: anchor.width, height: anchor.height }}
          >
            <Menu label="Appearance" align="left-end" className="w-64">
              <div className="px-2 pb-1.5 pt-1" role="presentation">
                <div className="px-1 pb-1.5 text-micro font-medium uppercase tracking-wider text-ex-muted">Appearance</div>
                <ThemeSwitcher inMenu />
              </div>
            </Menu>
          </div>,
          document.body,
        )}
    </div>
  );
}

export function RightDock({
  orderOpen,
  onToggleOrder,
  aiOpen,
  onToggleAi,
  blotterOpen,
  onToggleBlotter,
  dockTool,
  onToggleTool,
  onShowShortcuts,
  terminalPanels,
  onTerminalTool,
}: RightDockProps) {
  const termOn = (tool: TerminalTool) => (isTerminalBottomTool(tool) ? terminalPanels.bottom : terminalPanels.right) === tool;
  return (
    <nav
      aria-label="Panels"
      className="relative flex w-14 shrink-0 flex-col items-center gap-1 overflow-y-auto border-l border-ex-border bg-ex-panel py-2 [scrollbar-width:none]"
    >
      <DockButton active={orderOpen} label="Trade" shortcut="Shift+T" onClick={onToggleOrder}>
        <path d="M7 7h11M15 4l3 3-3 3M17 17H6M9 14l-3 3 3 3" />
      </DockButton>
      <DockButton active={aiOpen} label="AI assistant" shortcut="Shift+A" onClick={onToggleAi}>
        <path d="M12 3.5 13.4 8 18 9.4 13.4 10.8 12 15.5 10.6 10.8 6 9.4 10.6 8 12 3.5z" />
        <path d="M18 14.5 18.7 16.6 20.8 17.3 18.7 18 18 20.1 17.3 18 15.2 17.3 17.3 16.6 18 14.5z" />
      </DockButton>
      <Separator orientation="horizontal" className="!w-8" />
      <DockButton active={dockTool === "watchlist"} label="Watchlist" shortcut="Shift+W" onClick={() => onToggleTool("watchlist")}>
        <path d="M12 4.6 14.2 9l4.9.5-3.7 3.3 1 4.9L12 15.2l-4.4 2.5 1-4.9L4.9 9.5 9.8 9 12 4.6z" />
      </DockButton>
      <DockButton active={dockTool === "book"} label="Order book & time and sales" shortcut="Shift+D" onClick={() => onToggleTool("book")}>
        <path d="M4 6h7M4 10h5M4 14h6M4 18h4" />
        <path d="M14 6h6M16 10h4M15 14h5M17 18h3" />
      </DockButton>
      <DockButton active={dockTool === "alerts"} label="Price alerts" shortcut="Shift+L" onClick={() => onToggleTool("alerts")}>
        <path d="M18 15v-5a6 6 0 1 0-12 0v5l-1.6 2.4a.5.5 0 0 0 .42.77h14.36a.5.5 0 0 0 .42-.77L18 15z" />
        <path d="M10 19a2 2 0 0 0 4 0" />
      </DockButton>
      <DockButton active={dockTool === "flow"} label="Flow radar" shortcut="Shift+R" onClick={() => onToggleTool("flow")}>
        <circle cx="12" cy="12" r="8.5" />
        <circle cx="12" cy="12" r="4.5" opacity=".55" />
        <path d="M12 12l5.5-5.5" />
        <circle cx="15" cy="14.5" r="1" fill="currentColor" stroke="none" />
        <circle cx="9" cy="9.5" r="1" fill="currentColor" stroke="none" />
      </DockButton>
      <DockButton active={dockTool === "objects"} label="Objects & data window" shortcut="Shift+O" onClick={() => onToggleTool("objects")}>
        <path d="M5 5h6M5 12h6M5 19h6" />
        <path d="M14 5h5M14 12h5M14 19h5" opacity=".55" />
      </DockButton>
      <DockButton active={dockTool === "journal"} label="Trade journal" shortcut="Shift+J" onClick={() => onToggleTool("journal")}>
        <path d="M6 4h12v16H6z" />
        <path d="M9 4v16M12 8h3M12 11h3" />
      </DockButton>
      <Separator orientation="horizontal" className="!w-8" />
      <DockButton active={termOn("details")} label="Symbol details" onClick={() => onTerminalTool("details")}>
        <circle cx="12" cy="12" r="8.5" />
        <path d="M12 11v5.5M12 7.6v.01" />
      </DockButton>
      <DockButton active={termOn("calendar")} label="Economic calendar" onClick={() => onTerminalTool("calendar")}>
        <rect x="4" y="5.5" width="16" height="14" rx="2" />
        <path d="M4 10h16M8.5 3.5v4M15.5 3.5v4" />
      </DockButton>
      <DockButton active={termOn("news")} label="News" onClick={() => onTerminalTool("news")}>
        <path d="M5 5h11v14H7a2 2 0 0 1-2-2V5z" />
        <path d="M16 9h3v8a2 2 0 0 1-2 2M8 9h5M8 12.5h5M8 16h3" />
      </DockButton>
      <DockButton active={termOn("screener")} label="Screener" onClick={() => onTerminalTool("screener")}>
        <path d="M4 5h16l-6 7.5V18l-4 1.5v-7L4 5z" />
      </DockButton>
      <DockButton active={termOn("script")} label="Script editor" onClick={() => onTerminalTool("script")}>
        <path d="M8.5 8 4.5 12l4 4M15.5 8l4 4-4 4M13.5 5.5l-3 13" />
      </DockButton>
      <Separator orientation="horizontal" className="!w-8" />
      <DockButton active={blotterOpen} label="Paper trading" shortcut="Shift+P" onClick={onToggleBlotter}>
        <path d="M5 6h14M5 12h14M5 18h9" />
      </DockButton>
      <div className="mt-auto flex flex-col items-center gap-1">
        <ThemeDockButton />
        <IconButton label="Keyboard shortcuts" shortcut="?" size="xl" tooltip="left" glass onClick={onShowShortcuts}>
          <Icon size={22} strokeWidth={1.5}>
            <rect x="2.5" y="6" width="19" height="12" rx="2" />
            <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" />
          </Icon>
        </IconButton>
      </div>
    </nav>
  );
}
