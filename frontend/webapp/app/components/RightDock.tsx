import type { ReactNode } from "react";
import { Icon } from "./ui/Icon";
import { IconButton } from "./ui/IconButton";

interface RightDockProps {
  orderOpen: boolean;
  onToggleOrder: () => void;
  aiOpen: boolean;
  onToggleAi: () => void;
  blotterOpen: boolean;
  onToggleBlotter: () => void;
  onShowShortcuts: () => void;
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
  shortcut: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <IconButton label={label} shortcut={shortcut} active={active} size="lg" tooltip="left" onClick={onClick}>
      <Icon size={20} strokeWidth={1.5}>
        {children}
      </Icon>
    </IconButton>
  );
}

export function RightDock({ orderOpen, onToggleOrder, aiOpen, onToggleAi, blotterOpen, onToggleBlotter, onShowShortcuts }: RightDockProps) {
  return (
    <nav aria-label="Panels" className="relative flex w-11 shrink-0 flex-col items-center gap-0.5 border-l border-ex-border bg-ex-panel py-1.5">
      <DockButton active={orderOpen} label="Trade" shortcut="Shift+T" onClick={onToggleOrder}>
        <path d="M7 7h11M15 4l3 3-3 3M17 17H6M9 14l-3 3 3 3" />
      </DockButton>
      <DockButton active={aiOpen} label="AI assistant" shortcut="Shift+A" onClick={onToggleAi}>
        <path d="M12 3.5 13.4 8 18 9.4 13.4 10.8 12 15.5 10.6 10.8 6 9.4 10.6 8 12 3.5z" />
        <path d="M18 14.5 18.7 16.6 20.8 17.3 18.7 18 18 20.1 17.3 18 15.2 17.3 17.3 16.6 18 14.5z" />
      </DockButton>
      <DockButton active={blotterOpen} label="Paper trading" shortcut="Shift+P" onClick={onToggleBlotter}>
        <path d="M5 6h14M5 12h14M5 18h9" />
      </DockButton>
      <div className="mt-auto">
        <IconButton label="Keyboard shortcuts" shortcut="?" size="lg" tooltip="left" onClick={onShowShortcuts}>
          <Icon size={18} strokeWidth={1.5}>
            <rect x="2.5" y="6" width="19" height="12" rx="2" />
            <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" />
          </Icon>
        </IconButton>
      </div>
    </nav>
  );
}
