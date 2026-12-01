// A dialog in a portal over the whole terminal: focus moves into it, Tab stays inside, and focus
// returns to whatever opened it. Escape and a click on the backdrop close it.
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useDismiss } from "./dismiss";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Modal({
  open,
  onClose,
  label,
  className = "max-w-lg",
  position = "top",
  children,
}: {
  open: boolean;
  onClose: () => void;
  /** Accessible name of the dialog. */
  label: string;
  /** Width of the panel. */
  className?: string;
  /** "top" for search-style dialogs, "center" for confirmations. */
  position?: "top" | "center";
  children: ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  useDismiss(open, onClose, [panelRef]);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    // An element with autoFocus has focus already; otherwise take the first control.
    if (panel && !panel.contains(document.activeElement)) {
      (panel.querySelector<HTMLElement>("[data-autofocus]") ?? panel.querySelector<HTMLElement>(FOCUSABLE) ?? panel).focus();
    }
    return () => {
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [open]);

  if (!open || typeof document === "undefined") return null;

  const trapTab = (e: KeyboardEvent) => {
    if (e.key !== "Tab") return;
    const items = Array.from(panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return createPortal(
    <div
      className={`fixed inset-0 z-(--z-modal) flex justify-center bg-black/60 px-4 ${
        position === "top" ? "items-start pt-[12vh]" : "items-center"
      }`}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        onKeyDown={trapTab}
        className={`w-full overflow-hidden rounded-md border border-ex-border-strong bg-ex-panel shadow-2xl shadow-black/70 outline-none ${className}`}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
