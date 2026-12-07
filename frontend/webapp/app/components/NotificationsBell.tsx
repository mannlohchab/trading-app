// Toolbar bell: unread badge and a dropdown with recent notifications (alerts, fills, system).
import { useRef, useState } from "react";
import { formatDateTime } from "../lib/format";
import { clearNotifications, markAllNotificationsRead, useNotifications } from "../lib/notifications";
import { useDismiss } from "./ui/dismiss";
import { Icon } from "./ui/Icon";
import { IconButton } from "./ui/IconButton";
import { Menu } from "./ui/Menu";

const KIND_DOT: Record<string, string> = { alert: "bg-ex-star", fill: "bg-ex-up", system: "bg-ex-accent-soft" };

export function NotificationsBell() {
  const notifications = useNotifications();
  const unread = notifications.filter((n) => !n.read).length;
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(open, () => setOpen(false), [ref]);

  const toggle = () => {
    setOpen((o) => {
      if (!o) markAllNotificationsRead();
      return !o;
    });
  };

  return (
    <div ref={ref} className="relative">
      <IconButton label="Notifications" active={open} onClick={toggle}>
        <Icon size={16} strokeWidth={1.6}>
          <path d="M18 15v-5a6 6 0 1 0-12 0v5l-1.6 2.4a.5.5 0 0 0 .42.77h14.36a.5.5 0 0 0 .42-.77L18 15z" />
          <path d="M10 19a2 2 0 0 0 4 0" />
        </Icon>
        {unread > 0 && (
          <span className="absolute right-0.5 top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-ex-down px-0.5 text-[9px] font-semibold leading-none text-white">
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </IconButton>
      {open && (
        <Menu label="Notifications" align="bottom-end" className="w-80">
          <div className="flex items-center justify-between px-3 py-2" role="presentation">
            <span className="text-body font-semibold text-ex-text">Notifications</span>
            {notifications.length > 0 && (
              <button
                type="button"
                onClick={() => clearNotifications()}
                className="text-micro text-ex-muted hover:text-ex-text"
              >
                Clear all
              </button>
            )}
          </div>
          <div className="max-h-80 overflow-y-auto border-t border-ex-border" role="presentation">
            {!notifications.length ? (
              <p className="px-3 py-6 text-center text-label text-ex-muted">
                Nothing yet. Price alerts and order fills land here.
              </p>
            ) : (
              notifications.map((n) => (
                <div key={n.id} className="flex items-start gap-2 px-3 py-2 hover:bg-ex-panel-2">
                  <span aria-hidden className={`mt-1.5 size-1.5 shrink-0 rounded-full ${KIND_DOT[n.kind] ?? "bg-ex-field"}`} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-body text-ex-text">{n.title}</div>
                    {n.body && <div className="truncate text-label text-ex-muted">{n.body}</div>}
                    <div className="text-micro text-ex-muted">{formatDateTime(n.time)}</div>
                  </div>
                </div>
              ))
            )}
          </div>
        </Menu>
      )}
    </div>
  );
}
