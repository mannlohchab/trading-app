import type { ReactNode } from "react";

interface RightDockProps {
  orderOpen: boolean;
  onToggleOrder: () => void;
  aiOpen: boolean;
  onToggleAi: () => void;
  blotterOpen: boolean;
  onToggleBlotter: () => void;
}

function DockButton({
  active,
  label,
  onClick,
  children,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      className={`flex size-9 items-center justify-center rounded ${
        active ? "bg-ex-panel-2 text-ex-text" : "text-ex-muted hover:bg-ex-panel-2 hover:text-ex-text"
      }`}
    >
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        {children}
      </svg>
    </button>
  );
}

export function RightDock({ orderOpen, onToggleOrder, aiOpen, onToggleAi, blotterOpen, onToggleBlotter }: RightDockProps) {
  return (
    <div className="flex w-11 shrink-0 flex-col items-center gap-0.5 border-l border-ex-border bg-ex-panel py-1.5">
      <DockButton active={orderOpen} label="Trade" onClick={onToggleOrder}>
        <path d="M7 7h11M15 4l3 3-3 3M17 17H6M9 14l-3 3 3 3" />
      </DockButton>
      <DockButton active={aiOpen} label="AI" onClick={onToggleAi}>
        <path d="M12 3.5 13.4 8 18 9.4 13.4 10.8 12 15.5 10.6 10.8 6 9.4 10.6 8 12 3.5z" />
        <path d="M18 14.5 18.7 16.6 20.8 17.3 18.7 18 18 20.1 17.3 18 15.2 17.3 17.3 16.6 18 14.5z" />
      </DockButton>
      <DockButton active={blotterOpen} label="Paper trading" onClick={onToggleBlotter}>
        <path d="M5 6h14M5 12h14M5 18h9" />
      </DockButton>
    </div>
  );
}
