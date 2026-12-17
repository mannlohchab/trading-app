import type { ReactNode } from "react";
import { CloseIcon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";

/** Shared chrome for dock tool panels: title row matching the AI panel's header. */
export function PanelHeader({ title, actions, onClose }: { title: string; actions?: ReactNode; onClose: () => void }) {
  return (
    <header className="flex h-[38px] shrink-0 items-center gap-2 border-b border-ex-border pl-3 pr-1.5">
      <h2 className="flex-1 truncate text-body font-semibold text-ex-text">{title}</h2>
      {actions}
      <IconButton label="Close panel" onClick={onClose}>
        <CloseIcon />
      </IconButton>
    </header>
  );
}
