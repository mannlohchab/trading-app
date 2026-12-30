// Mono's page layout: a slim header, a tab row, then content that runs edge to edge in the frame.
// The flat styling (cards, cells, tables, tabs) lives under .mono-page in app.css.
import type { ReactNode } from "react";
import { Icon } from "../ui/Icon";

const ICONS = {
  portfolio: "M5 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2zM8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12h18",
  market: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.500-3.500 9c-2.500-2.500-3.500-5.500-3.500-9s1-6.500 3.500-9z",
  backtest: "M4 17l5-5 4 4 7-8M15 8h5v5",
  admin: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4",
  journal: "M5 4.5A1.5 1.5 0 0 1 6.5 3H19v18H6.5A1.5 1.5 0 0 1 5 19.5zM9 3v18M12.5 8H16M12.5 12H16",
};

export function MonoFrame({
  title,
  icon,
  actions,
  tabs,
  children,
  className = "h-full",
}: {
  title: ReactNode;
  icon: keyof typeof ICONS;
  actions?: ReactNode;
  tabs?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`mono-ui mono-page overflow-y-auto pb-24 ${className}`}>
      <header className="mono-head flex min-h-11 flex-wrap items-center gap-2 border-b border-ex-border px-5 py-2 max-md:px-3">
        <Icon size={16}>
          <path d={ICONS[icon]} />
        </Icon>
        <h1 className="min-w-0 text-[13px] font-[440] text-ex-text">{title}</h1>
        {actions && <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      {tabs && <div className="flex min-h-11 flex-wrap items-center gap-2 border-b border-ex-border px-3 py-2">{tabs}</div>}
      {children}
    </div>
  );
}
