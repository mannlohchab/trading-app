// Short notices in the bottom-right corner: order results, failed actions, connection changes, and
// "Undo" after deleting drawings. Errors stay longer and are announced assertively.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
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

/** Room a toast stack needs beside the ticket: its own 20rem and a gap on both sides. */
const STACK_WIDTH = 320;
const GAP = 12;

/**
 * Keeps toasts off the open order ticket, so "Order placed" never covers Buy / Sell: beside the
 * ticket, or just above its button when the screen has no room beside it. Undefined leaves the corner.
 */
function clearOfTicket(): CSSProperties | undefined {
  const ticket = document.getElementById("paper-order-ticket");
  const box = ticket?.getBoundingClientRect();
  if (!box?.width) return undefined;
  if (box.left >= STACK_WIDTH + 2 * GAP) return { right: window.innerWidth - box.left + GAP, bottom: window.innerHeight - box.bottom + GAP };
  const submit = ticket?.querySelector('button[type="submit"]')?.getBoundingClientRect();
  return submit ? { bottom: window.innerHeight - submit.top + GAP } : undefined;
}

const MAX_VISIBLE = 4;
let seq = 0;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const [place, setPlace] = useState<CSSProperties>();
  useLayoutEffect(() => {
    if (!items.length) return;
    const update = () => setPlace(clearOfTicket());
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [items]);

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
      <div style={place} className="pointer-events-none fixed bottom-12 right-14 z-(--z-toast) flex w-80 max-w-[calc(100vw-2rem)] flex-col items-stretch gap-2">
        {items.map((t) => (
          <ToastView key={t.id} toast={t} onClose={() => dismiss(t.id)} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

const TONE: Record<ToastTone, { dot: string; timer: string }> = {
  info: { dot: "bg-ex-accent-soft shadow-[0_0_10px_rgba(41,151,255,0.8)]", timer: "bg-ex-accent-soft/70" },
  success: { dot: "bg-ex-up shadow-[0_0_10px_rgba(48,209,88,0.8)]", timer: "bg-ex-up/70" },
  error: { dot: "bg-ex-down shadow-[0_0_10px_rgba(255,69,58,0.8)]", timer: "bg-ex-down/70" },
};

const EXIT_MS = 180;

/** A number per toast object, so the timer line restarts when a toast is replaced. */
const runIds = new WeakMap<object, number>();
let runSeq = 0;
function seqOf(toast: object): number {
  let id = runIds.get(toast);
  if (id === undefined) runIds.set(toast, (id = ++runSeq));
  return id;
}

function ToastView({ toast, onClose }: { toast: ToastItem; onClose: () => void }) {
  const duration = toast.duration ?? (toast.tone === "error" || toast.action ? 7000 : 4000);
  const [paused, setPaused] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const exitTimer = useRef<number | undefined>(undefined);
  // Play the exit animation, then remove.
  const close = useCallback(() => {
    setLeaving(true);
    window.clearTimeout(exitTimer.current);
    exitTimer.current = window.setTimeout(() => closeRef.current(), EXIT_MS);
  }, []);
  // A toast pushed again with the same id replaces this one: show it afresh and restart its timer.
  useEffect(() => {
    window.clearTimeout(exitTimer.current);
    setLeaving(false);
  }, [toast]);
  useEffect(() => () => window.clearTimeout(exitTimer.current), []);

  // The timer line drains with the toast's life; when it finishes the toast closes. Pausing it on
  // hover pauses the countdown too, so the two can't drift apart.
  return (
    <div
      role={toast.tone === "error" ? "alert" : "status"}
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      className={`pointer-events-auto relative flex overflow-hidden lg lg--strong lg-blur lg-rim rounded-2xl ${
        leaving ? "toast-out" : "toast-in"
      }`}
    >
      <span className="flex w-8 shrink-0 justify-center pt-[15px]" aria-hidden>
        <span className={`size-2 rounded-full ${TONE[toast.tone].dot}`} />
      </span>
      <div className="min-w-0 flex-1 py-2.5 pr-1">
        <div className="text-body font-medium text-ex-text">{toast.title}</div>
        {toast.description && <div className="mt-0.5 break-words text-label text-ex-muted">{toast.description}</div>}
      </div>
      {toast.action && (
        <button
          type="button"
          onClick={() => {
            toast.action?.onClick();
            close();
          }}
          className="press my-2 shrink-0 self-center rounded-full bg-fg/[0.07] px-3 py-1 text-body font-semibold text-ex-accent-soft hover:bg-fg/[0.12] hover:text-ex-text"
        >
          {toast.action.label}
        </button>
      )}
      <button
        type="button"
        aria-label="Dismiss"
        onClick={close}
        className="press flex w-8 shrink-0 items-start justify-center pt-3 text-ex-muted hover:text-ex-text"
      >
        <CloseIcon size={12} />
      </button>
      {duration > 0 && !leaving && (
        <span
          aria-hidden
          key={seqOf(toast)}
          onAnimationEnd={close}
          className={`toast-timer absolute inset-x-0 bottom-0 h-0.5 ${TONE[toast.tone].timer}`}
          style={{ animationDuration: `${duration}ms`, animationPlayState: paused ? "paused" : "running" }}
        />
      )}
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
