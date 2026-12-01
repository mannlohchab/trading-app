// Short notices in the bottom-right corner: order results, failed actions, connection changes, and
// "Undo" after deleting drawings. Errors stay longer and are announced assertively.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CloseIcon } from "./Icon";

export type ToastTone = "info" | "success" | "error";

export interface ToastInput {
  tone?: ToastTone;
  title: string;
  description?: string;
  action?: { label: string; onClick: () => void };
  /** ms; 0 keeps it until closed. Defaults: 4 s, 7 s for errors and toasts with an action. */
  duration?: number;
  /** A toast with the same id replaces the previous one instead of stacking. */
  id?: string;
}

interface ToastItem extends ToastInput {
  id: string;
  tone: ToastTone;
}

type Push = (toast: ToastInput) => string;

const ToastContext = createContext<{ push: Push; dismiss: (id: string) => void } | null>(null);

const MAX_VISIBLE = 4;
let seq = 0;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => setItems((list) => list.filter((t) => t.id !== id)), []);

  const push = useCallback<Push>((input) => {
    const id = input.id ?? `t${++seq}`;
    const item: ToastItem = { ...input, id, tone: input.tone ?? "info" };
    setItems((list) => [...list.filter((t) => t.id !== id), item].slice(-MAX_VISIBLE));
    return id;
  }, []);

  const value = useMemo(() => ({ push, dismiss }), [push, dismiss]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed bottom-12 right-14 z-(--z-toast) flex w-80 max-w-[calc(100vw-2rem)] flex-col items-stretch gap-2">
        {items.map((t) => (
          <ToastView key={t.id} toast={t} onClose={() => dismiss(t.id)} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

const TONE_BAR: Record<ToastTone, string> = {
  info: "bg-ex-accent",
  success: "bg-ex-up",
  error: "bg-ex-down",
};

function ToastView({ toast, onClose }: { toast: ToastItem; onClose: () => void }) {
  const duration = toast.duration ?? (toast.tone === "error" || toast.action ? 7000 : 4000);
  const [paused, setPaused] = useState(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!duration || paused) return;
    const t = window.setTimeout(() => closeRef.current(), duration);
    return () => window.clearTimeout(t);
  }, [duration, paused, toast]);

  return (
    <div
      role={toast.tone === "error" ? "alert" : "status"}
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      className="pointer-events-auto flex overflow-hidden rounded-md border border-ex-border-strong bg-ex-panel-2 shadow-xl shadow-black/60"
    >
      <span className={`w-1 shrink-0 ${TONE_BAR[toast.tone]}`} aria-hidden />
      <div className="min-w-0 flex-1 px-3 py-2.5">
        <div className="text-body font-medium text-ex-text">{toast.title}</div>
        {toast.description && <div className="mt-0.5 break-words text-label text-ex-muted">{toast.description}</div>}
      </div>
      {toast.action && (
        <button
          type="button"
          onClick={() => {
            toast.action?.onClick();
            onClose();
          }}
          className="shrink-0 px-3 text-body font-semibold text-ex-accent-soft hover:text-ex-text"
        >
          {toast.action.label}
        </button>
      )}
      <button
        type="button"
        aria-label="Dismiss"
        onClick={onClose}
        className="flex w-8 shrink-0 items-start justify-center pt-2.5 text-ex-muted hover:text-ex-text"
      >
        <CloseIcon size={12} />
      </button>
    </div>
  );
}

/** `toast({ title, tone, ... })`. Outside a ToastProvider it does nothing. */
export function useToast() {
  const ctx = useContext(ToastContext);
  return useMemo(
    () => ({
      toast: ctx?.push ?? (() => ""),
      dismiss: ctx?.dismiss ?? (() => undefined),
    }),
    [ctx],
  );
}
